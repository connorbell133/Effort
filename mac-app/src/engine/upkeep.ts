import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  api,
  findBlock,
  loadState,
  record,
  rex,
  run,
  sessions,
  stateDir,
  successor,
  updateState,
  type Bag,
} from "./core.ts";
import { loadBurst } from "./burst.ts";
import { checkoutLines } from "./checkouts.ts";
import { mapLanes, mapLines } from "../shared/checkoutMap.ts";
import { freePinned, policyOf } from "./checkoutPolicy.ts";
import { removeGuards } from "./sharedCheckouts.ts";
import { branch, checkoutOf, fetchPrs, jjOnly, repoOf, topLevel, worktrees } from "./gitinfo.ts";
import { board, collect, doctor, handoff, handoffText, held, inbox, mapSource, portfolio, ticketRows } from "./model.ts";
import { autoAct, detachMemo, holdEngine, startDue } from "./acting.ts";
import { startStandaloneQueueWhenReady } from "./queue.ts";
import { verdictMark } from "./verdicts.ts";
import { ignoredIn, ignoredNote, sweepForks } from "./forks.ts";

export function saveScreen(cfg: Bag, b: Bag): string | null {
  mkdirSync(cfg.archive, { recursive: true });
  const date = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const stem = join(cfg.archive, b.name.replace(/[^A-Za-z0-9_.-]+/g, "-") + "-" + stamp);
  let text: string;
  try {
    text = rex("capture", "-b", b.id, "--trim", "--unwrap");
  } catch {
    return null;
  }
  for (let i = 0; ; i++) {
    const path = stem + (i ? "-" + i : "") + ".txt";
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}
export function archiveEntry(b: Bag, st: Bag, screen: string | null = null, at?: string): Bag {
  const sp = st.spawned[b.id] || b.spawn || {},
    tr = st.transcripts[b.id] || {},
    predecessor = st.predecessors?.[b.id];
  return {
    ...(predecessor ? { predecessor } : {}),
    ...(sp.handed_to ? { handed_to: sp.handed_to, handed_to_block: sp.handed_to_block } : {}),
    ...Object.fromEntries(["switch_at", "switch_model"].filter((k) => k in tr).map((k) => [k, tr[k]])),
    name: b.name || sp.name || b.id.slice(-8),
    role: b.role || "agent",
    profile: sp.profile ?? null,
    task: sp.task || b.task || "",
    cwd: b.cwd || sp.dir || "",
    transcript: tr.transcript_path ?? null,
    screen,
    kind: tr.kind ?? null,
    ...(tr.previous?.length ? { previous: tr.previous } : {}),
    report: sp.report && existsSync(sp.report) ? sp.report : null,
    prs: (b.prs || []).map((p: Bag) => ({ repo: p.repo, n: p.n, url: p.url, state: p.state.toLowerCase() })),
    branch: sp.branch ?? null,
    ...(sp.request_id ? { request_id: sp.request_id, label: sp.label } : {}),
    closed_at: at || new Date().toISOString(),
  };
}
export function archived(cfg: Bag, liveIds?: Set<string>): Bag[] {
  const st = loadState(cfg),
    prior = new Set(Object.values(st.predecessors));
  const out: Bag[] = Object.keys(st.archived)
    .filter((k) => !prior.has(k))
    .map((id) => ({ id, ...st.archived[id] }));
  if (cfg.project_lead) {
    // Older releases identified an orchestrator by program status. A sign-in screen could be archived as a service.
    const recorded = out.filter(b => b.role === "service" && b.name === cfg.orchestrator && !st.spawned[b.id] &&
      b.transcript && b.transcript === st.transcripts[b.id]?.transcript_path);
    const lead = st.project_lead ? recorded.find(b => b.id === st.project_lead.block) : recorded.length === 1 ? recorded[0] : undefined;
    if (lead) lead.role = "orchestrator";
  }
  if (liveIds) {
    // A lost Rex session never ran archive. Its orchestrator (a dedicated lead, or any effort's once its session is
    // gone) can have a transcript without a spawn record.
    const ids = new Set(Object.keys(st.spawned));
    const gone = !liveIds.size;
    const unspawned: string[] = [];
    if (cfg.project_lead || gone) {
      for (const [id, tr] of Object.entries<Bag>(st.transcripts))
        if ((tr.transcript_path || tr.previous?.length) && !ids.has(id)) {
          ids.add(id);
          // A switched burst's old block and an archived chat are not orchestrator candidates.
          if (!prior.has(id) && !(id in st.archived)) unspawned.push(id);
        }
    }
    // With the session gone, the one recorded conversation no burst started is its orchestrator's.
    const orchestrator = !cfg.project_lead && gone && cfg.orchestrator && unspawned.length === 1
      && !out.some((b) => b.role === "orchestrator") ? unspawned[0] : null;
    for (const id of ids) {
      if (liveIds.has(id) || id in st.archived || prior.has(id)) continue;
      const t = st.transcripts[id]?.transcript_path,
        at = t && statSync(t, { throwIfNoEntry: false })?.mtime.toISOString();
      const block = st.project_lead?.block === id
        ? { id, name: cfg.orchestrator, role: "orchestrator", cwd: cfg.project?.root }
        : id === orchestrator
          ? { id, name: cfg.orchestrator, role: "orchestrator" }
          : { id };
      const activity = at || st.spawned[id]?.at || st.closed || statSync(cfg.state).mtime.toISOString();
      out.push({ id, ...archiveEntry(block, st, null, activity) });
    }
  }
  return out.sort((a, b) => Date.parse(b.closed_at) - Date.parse(a.closed_at));
}
function archive(cfg: Bag, b: Bag, screen: string | null) {
  updateState(cfg, (st) => {
    st.archived[b.id] = archiveEntry(b, st, screen);
    // A closed block holds nothing: its leased ports and claimed items are free for the next block.
    delete st.holds[b.id];
  });
}
export { retire as retireBlock };
function retire(cfg: Bag, b: Bag, sid: string): string | null {
  const screen = saveScreen(cfg, b);
  let window: string | null = null;
  if (b.placed && b.nblocks === 1 && b.window) {
    const view = JSON.parse(rex("session", "inspect", sid, "--json"));
    const current = view.windows?.find((w: Bag) => w.window_id === b.window);
    const blocks: Bag[] = current?.layers?.flatMap((layer: Bag) => layer.blocks || []) || [];
    if (blocks.length === 1 && blocks[0].block_id === b.id) window = b.window;
  }
  if (window) rex("window", "close", "-s", sid, window);
  else rex("block", "close", "-s", sid, b.id);
  archive(cfg, b, screen);
  return screen;
}
export async function closeEffort(cfg: Bag, d: Bag, dry = true): Promise<string[]> {
  const st = loadState(cfg),
    did = dry ? "would " : "",
    keep: Bag[] = d.blocks.filter((b: Bag) => b.role !== "cockpit");
  const dirs = new Map<string, Bag>();
  for (const sp of Object.values(st.spawned) as Bag[]) if (sp.dir) dirs.set(sp.dir, sp);
  const out: string[] = [];
  const warned = new Set<string>();
  const warnJj = (dir: string, name: string) => {
    const [top, gitDir] = checkoutOf(dir);
    if (!top || gitDir) return false;
    if (!warned.has(top)) out.push(`Live changes unchecked in jj workspace ${name} (${top}).`);
    warned.add(top);
    return true;
  };
  for (const b of keep) warnJj(b.cwd, b.name);
  for (const [dir, sp] of dirs) {
    if (warnJj(dir, sp.name)) continue;
    let status: string;
    try {
      status = run("git", "-C", dir, "status", "--porcelain");
    } catch {
      continue;
    }
    for (const line of status.split("\n").filter((s) => s.trim()))
      out.push(`uncommitted in ${sp.name} (${dir}): ${line.trim()}`);
  }
  const ids = new Set(keep.map((b) => b.id)),
    gone = Object.keys(st.spawned).filter((k) => !ids.has(k) && !st.archived[k]);
  out.push(...keep.map((b) => `${did}close ${b.name} (${b.role})`));
  if (gone.length)
    out.push(
      `${did}file ${gone.length} burst${gone.length === 1 ? "" : "s"} whose block is already gone: ${gone.map((k) => st.spawned[k].name || k.slice(-8)).join(", ")}`,
    );
  const guarded = Object.keys(st.checkout_policy ?? {});
  if (guarded.length) out.push(did + "put back the Git hooks of " + guarded.join(", ") + " (its checkout guard)");
  if (d.sid) out.push(did + "write the final handoff", did + "kill the Rex session " + cfg.session);
  else out.push(did + "mark it archived (its Rex session is already gone)");
  if (!dry) {
    if (d.sid) await handoffText(cfg, d);
    for (const b of keep) archive(cfg, b, saveScreen(cfg, b));
    removeGuards(cfg);
    updateState(cfg, (cur) => {
      delete cur.checkout_policy;
      for (const id of gone) if (!cur.archived[id] && cur.spawned[id]) cur.archived[id] = archiveEntry({ id }, cur);
      cur.closed = new Date().toISOString();
    });
  }
  return out;
}
/** Whether `cwd` is `path` or a folder in it. */
export function inside(path: string, cwd: string) {
  const rel = relative(path, cwd);
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/");
}
export function sweepable(inPr: boolean, dirty: string, users: string[]): string | null {
  if (users.length) return [...new Set(users)].join(", ") + " still works in it";
  if (dirty) return "it has uncommitted changes";
  return inPr ? null : "its branch has commits that are not in the merged PR";
}
function within(path: string, tip: string, head: string) {
  if (tip === head) return true;
  try {
    run("git", "-C", path, "merge-base", "--is-ancestor", tip, head);
    return true;
  } catch {
    return false;
  }
}
export async function sweep(cfg: Bag, d: Bag, dry = true, skip = new Set<string>(), got: Bag = {}): Promise<string[]> {
  const out: string[] = [],
    did = dry ? "would " : "";
  Object.assign(got, { retired: [], removed: [], kept: [], forgotten: [] });
  const retiring: Bag[] = d.retire.filter((b: Bag) => !skip.has(b.name));
  const gone = new Set(retiring.map((b) => b.id));
  for (const b of retiring) {
    out.push(did + "retire " + b.name + (dry ? "" : " → " + (retire(cfg, b, d.sid) || "no screen saved")));
    got.retired.push({ block: b.id, name: b.name });
  }
  const live: Bag[] = d.blocks.filter((b: Bag) => !gone.has(b.id)),
    st = loadState(cfg);
  const dirs = [...d.blocks.map((b: Bag) => b.cwd), ...(Object.values(st.spawned) as Bag[]).map((s) => s.dir)];
  const mains = new Set(dirs.filter((cwd) => !jjOnly(cwd)).map((cwd) => repoOf(cwd)[0]).filter((main): main is string => !!main));
  const pc = { dir: join(stateDir, ".pr-cache"), ttl: cfg.pr_poll_seconds };
  let pins: Set<string> | undefined; // read only when a checkout is about to go
  for (const main of [...mains].sort()) {
    if (jjOnly(main)) continue;
    const [, repo] = repoOf(main),
      trees = worktrees(main);
    if (!dry) {
      try {
        run("git", "-C", main, "fetch", "-q", "--prune");
      } catch (e) {
        out.push(main + ": fetch failed: " + String(e).slice(-120));
      }
    }
    const prs = repo
      ? await fetchPrs(new Set([repo]), cfg.ticket, cfg.since_days, null, new Set(Object.keys(trees)), pc)
      : [];
    const merged = prs.filter((p) => p.state === "MERGED");
    for (const br of new Set(merged.map((p) => p.branch))) {
      const path = trees[br],
        group = merged.filter((p) => p.branch === br).sort((a, b) => b.n - a.n),
        pr = group[0];
      if (!path || resolve(path) === resolve(main) || skip.has(path)) continue;
      if (statSync(join(path, ".jj"), { throwIfNoEntry: false })?.isDirectory() || jjOnly(path)) {
        const reason = "it belongs to a jj workspace";
        out.push("kept " + path + ": " + reason);
        got.kept.push({ path, reason });
        continue;
      }
      const users = live
        .filter((b) => b.cwd && inside(path, b.cwd))
        .map((b) => b.name);
      const git = (...args: string[]) => run("git", "-C", path, ...args).trim();
      const tip = git("rev-parse", "HEAD");
      const mismatch = branch(path) !== br || !tip;
      const why = mismatch
        ? "its branch changed during sweep"
        : sweepable(
            group.some((p) => within(path, tip, p.head)),
            git("status", "--porcelain"),
            users,
          );
      if (why) {
        out.push("kept " + path + ": " + why);
        got.kept.push({ path, reason: why });
        continue;
      }
      const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
      // As a burst reads them: a pin may name a folder inside its checkout.
      pins ??= new Set(policyOf(loadBurst(cfg)).pinned.map((d) => topLevel(real(d)) ?? real(d)));
      if (pins.has(real(path))) {
        // A pinned checkout stays, free for the next burst.
        const why = `pinned: ${did}detach it at the base and delete branch ${br} (#${pr.n} merged)`;
        if (!dry) freePinned(path, br, tip);
        out.push("kept " + path + ": " + why);
        got.kept.push({ path, reason: why });
        continue;
      }
      // Ignored files (a bootstrap's .env, build output) go with the worktree: said, as merge-back and abandon say it.
      const ignored = ignoredIn(path);
      if (!dry) {
        run("git", "-C", main, "worktree", "remove", path);
        // The expected old value protects commits added after the checks.
        run("git", "-C", main, "update-ref", "-d", "refs/heads/" + br, tip);
      }
      out.push(`${did}remove ${path} and branch ${br} (#${pr.n} merged)` + ignoredNote(ignored));
      got.removed.push({ path, branch: br, pr: pr.n, ...(ignored.length ? { ignored } : {}) });
    }
    if (!dry) {
      let head = "";
      try {
        head = run("git", "-C", main, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
          .trim()
          .replace(/^origin\//, "");
      } catch {
        /* no default branch */
      }
      if (head && branch(main) === head) {
        try {
          // Upkeep, not the caller's own change: a shared checkout's guard would refuse a helper's pull halfway.
          run("env", "-u", "REX_BLOCK", "git", "-C", main, "pull", "-q", "--ff-only");
          out.push(main + ": " + head + " is up to date");
        } catch (e) {
          out.push(main + ": pull failed: " + String(e).slice(-120));
        }
      } else out.push(main + ": on " + (branch(main) || "no branch") + ", fetched only");
    }
  }
  // Forks merged back whose worktree stayed (a block still worked there): removed once nothing would be lost.
  out.push(...sweepForks(cfg, live, dry, skip, got));
  for (const row of (d.checkouts ?? []) as Bag[]) {
    if (!row.orphan || row.missing || row.own || skip.has(row.path)) continue;
    const head = row.head ? row.head.slice(0, 9) : "unknown";
    const work = row.changes == null ? "uncommitted files unknown" : `${row.changes} uncommitted paths`;
    const path = "'" + String(row.path).replaceAll("'", "'\"'\"'") + "'";
    const reason = `orphan ${row.kind}, ${row.branch ? row.branch + " at " : ""}${head}, ${work}; keep or run rex-effort abandon ${path}`;
    out.push(`kept ${row.path}: ${reason}`);
    got.kept.push({ path: row.path, reason });
  }
  const ids = new Set(live.map((b) => b.id)),
    stale = Object.keys(st.spawned).filter((k) => !ids.has(k) && !skip.has(st.spawned[k].name)),
    // Holds of a block that is neither live nor a burst: an ad hoc holder that closed, or a killed service start.
    orphans = Object.keys(st.holds).filter((k) => !ids.has(k) && !st.spawned[k]);
  if ((stale.length || orphans.length) && !dry)
    updateState(cfg, (cur) => {
      for (const id of stale) {
        if (!cur.spawned[id]) continue;
        cur.archived[id] ??= archiveEntry({ id }, cur);
        for (const key of ["spawned", "holds", "nudged", "transcripts"]) delete cur[key][id];
      }
      for (const id of orphans) if (!cur.spawned[id]) delete cur.holds[id];
    });
  got.forgotten = stale.map((block) => ({ block, name: st.spawned[block].name || block.slice(-8) }));
  if (stale.length)
    out.push(
      `${did}forget ${stale.length} finished burst${stale.length === 1 ? "" : "s"}: ${got.forgotten.map((s: Bag) => s.name).join(", ")}`,
    );
  if (orphans.length)
    out.push(`${did}free the holds of ${orphans.length} block${orphans.length === 1 ? "" : "s"} that ${orphans.length === 1 ? "is" : "are"} gone`);
  return out;
}

export function boardText(d: Bag) {
  const color = (s: string, c: string) => (c ? `\x1b[${c}m${s}\x1b[0m` : s);
  const title = (s: string, c: string) => "\n" + color("▌ " + s, "1;" + c);
  const out = [
    color(" " + d.session + " ", "1;97;45") + " " + color(new Date(d.at).toTimeString().slice(0, 8), "2"),
    title(`INBOX (${d.merge.length + d.asks.length})`, "93"),
  ];
  for (const p of d.merge) out.push("  " + color("MERGE  ", "1;32") + p.url + "  " + p.tickets.join(","));
  for (const b of d.asks)
    out.push(
      "  " + color("ASK    ", "1;33") + color(b.name.slice(0, 20).padEnd(20), "1") + " " + b.question.slice(0, 100),
    );
  out.push(title("PROGRESS", "94"));
  for (const p of d.progress)
    out.push(
      `  ${p.id.padEnd(10)}${p.children.filter((c: Bag) => c.stage === "done").length}/${p.children.length}  ${p.title.slice(0, 60)}`,
    );
  out.push(title("BLOCKS", "96"));
  for (const b of d.agent_blocks) {
    const min = Math.floor((Date.now() - Date.parse(b.since)) / 60_000);
    const age = !Number.isFinite(min)
      ? "-"
      : min < 60
        ? min + "m"
        : min < 1440
          ? Math.floor(min / 60) + "h" + String(min % 60).padStart(2, "0")
          : Math.floor(min / 1440) + "d";
    out.push(
      "  " +
        color(b.folder.slice(0, 12).padEnd(12), "2") +
        color(b.name.slice(0, 22).padEnd(22), "1") +
        " " +
        color(b.state.slice(0, 8).padEnd(8), b.state === "working" ? "1;38;2;255;79;216" : "") +
        color(age.padStart(6), !Number.isFinite(min) || min < 15 ? "2" : min < 120 ? "33" : "31"),
    );
  }
  if (d.checkouts?.length) {
    out.push(title("CHECKOUTS", "92"));
    for (const line of mapLines(mapLanes([mapSource(d)]))) out.push("  " + line);
  }
  return out.join("\n");
}
const asJson = (v: unknown) => console.log(JSON.stringify(v));
export async function modelCommand(cmd: string, _args: string[], cfg: Bag, values: Bag): Promise<void> {
  const json = !!values.json,
    dry = !values.yes;
  if (cmd === "portfolio") {
    if (json) return asJson(await portfolio());
    for (const s of sessions()) {
      try {
        const counts: Record<string, number> = {};
        for (const b of api(s.session_id, "session.list_blocks").blocks || []) {
          let records: Bag[];
          try {
            records =
              JSON.parse(rex("block", "call", "-s", s.session_id, "-b", b.block_id, "program_status", "{}")).records ||
              [];
          } catch {
            continue;
          }
          if (!records.length) continue;
          const state = records.some((r) => r.state === "blocked") ? "blocked" : records[0].state || "";
          counts[state] = (counts[state] || 0) + 1;
        }
        console.log(
          s.label +
            ": " +
            Object.keys(counts)
              .sort()
              .map((k) => k + " " + counts[k])
              .join(" "),
        );
      } catch {
        /* a session may close while iterating */
      }
    }
    return;
  }
  if (cmd === "doctor") {
    const problems = doctor(cfg);
    if (json) return asJson({ problems });
    console.log(problems.join("\n") || cfg.session + ": nothing broken");
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (cmd === "handoff") {
    const { requestLocalOperation } = await import("./operationClient.ts");
    const hosted = await requestLocalOperation(cfg, "handoff", { effort: cfg.name });
    if (json) return asJson(hosted?.result ?? await handoff(cfg));
    process.stdout.write(hosted && !hosted.result.final ? hosted.result.text : await handoffText(cfg));
    return;
  }
  if (cmd === "archived" || cmd === "archive" || cmd === "close") {
    // A failed Rex lookup is an error. Only a successful inventory can establish absence.
    const sid = sessions().find((s) => s.label === cfg.session || s.session_id === cfg.session)?.session_id;
    if (cmd === "archived") {
      const ids = sid ? (api(sid, "session.list_blocks").blocks || []).map((b: Bag) => b.block_id) : [];
      const list = archived(cfg, new Set(ids));
      if (json) return asJson(list);
      for (const x of list)
        console.log(
          `${x.closed_at.slice(0, 16)} ${x.name.padEnd(22)} ${x.role.padEnd(12)} ${x.transcript || x.screen || "-"}`,
        );
      if (!list.length) console.log("nothing archived");
      return;
    }
    const d = sid ? await collect(cfg, { sid }) : { sid: null, blocks: [] };
    const lines = await closeEffort(cfg, d, dry);
    if (!dry)
      record(cfg, "archive", {
        session: cfg.session,
        closed: d.blocks.filter((b: Bag) => b.role !== "cockpit").map((b: Bag) => ({ block: b.id, name: b.name })),
      });
    if (json) asJson(lines);
    else console.log([...lines, ...(dry ? ["rex-effort archive --yes does it"] : [])].join("\n"));
    if (!dry && sid) rex("session", "kill", sid);
    return;
  }
  if (cmd === "board") {
    if (json) return asJson(await board(cfg));
    const release = values.dry_run ? null : await holdEngine(cfg, "board");
    try {
      const d = await collect(cfg, { writeSignals: !!release });
      if (release) await autoAct(cfg, d, detachMemo(), true, startStandaloneQueueWhenReady);
      else if (!values.dry_run) await startDue(cfg, d.blocks, startStandaloneQueueWhenReady);
      console.log(boardText(d));
    } finally {
      release?.();
    }
    return;
  }
  const d = await collect(cfg);
  if (cmd === "inbox")
    return asJson(
      inbox(d).map((row) => ({
        id: row.kind === "merge" ? row.id : row.block,
        title: row.title,
        subtitle: row.kind === "merge" ? row.text : (row.verdict ? `${row.text} (${row.verdict.verdict} before: ${row.verdict.text || "-"})` : row.text).slice(0, 160),
      })),
    );
  if (cmd === "tickets") {
    const { ticketLines, ticketTable } = await import("./blockControl.ts");
    const rows = ticketTable(await ticketRows(d), d.blocks, values.parent);
    if (json) return asJson(rows);
    console.log(ticketLines(rows).join("\n") || (values.parent ? "no subtickets of " + values.parent : "no tickets"));
    return;
  }
  if (cmd === "checkouts") {
    if (json) return asJson(d.checkouts);
    for (const line of checkoutLines(d.checkouts)) console.log(line);
    return;
  }
  if (cmd === "blocks") {
    const asks = new Set(d.asks.map((b: Bag) => b.id)),
      done = new Set(d.done.map((b: Bag) => b.id));
    for (const b of d.blocks.filter((b: Bag) => b.role !== "cockpit")) {
      const p = b.prs[0],
        judged = verdictMark(b),
        mark = asks.has(b.id) ? "ASK" : done.has(b.id) && !judged ? "DONE" : judged || (b.unfinished ? "LEFT" : "-");
      const what = b.tickets.join(",") || b.task || "-",
        extra = [held(b), b.shared.length ? "shared" : ""].filter(Boolean).join(" ") || "-";
      const pr = p ? p.repo.split("/")[1] + "#" + p.n : "-";
      console.log(
        [
          b.name.padEnd(22),
          b.role.padEnd(12),
          (b.state || "-").padEnd(8),
          mark.padEnd(5),
          what.slice(0, 28).padEnd(28),
          pr.padEnd(14),
          extra.slice(0, 30).padEnd(30),
          (mark === "DONE" ? b.done : mark === "LEFT" ? b.unfinished : judged ? b.verdict.text || b.done || b.now : b.now).slice(0, 90),
        ].join(" "),
      );
    }
    return;
  }
  if (cmd === "sweep") {
    const got: Bag = {},
      lines = await sweep(cfg, d, dry, new Set((values.skip || []) as string[]), got);
    if (!dry) record(cfg, "sweep", got);
    if (json) return asJson(lines);
    console.log(
      [...lines, ...(dry && lines.length ? ["rex-effort sweep --yes does it"] : [])].join("\n") || "nothing to sweep",
    );
    return;
  }
  if (cmd !== "retire") throw Error("unknown command " + cmd);
  const named = values.block,
    target = named
      ? [
          findBlock(
            d.blocks.filter((b: Bag) => b.role !== "cockpit"),
            successor(loadState(cfg), named),
          ),
        ]
      : d.retire;
  const lines: string[] = [];
  for (const b of target) {
    if (b.role === "orchestrator") throw Error(b.name + " is the orchestrator: rex-effort close ends the whole effort");
    if (!named && dry) {
      lines.push("would retire " + b.name);
      continue;
    }
    const screen = retire(cfg, b, d.sid);
    record(cfg, "retire", { block: b.id, name: b.name, screen });
    lines.push("retired " + b.name + " → " + (screen || "no screen saved"));
  }
  if (json) return asJson(lines);
  console.log(lines.join("\n") || "nothing to retire");
}
