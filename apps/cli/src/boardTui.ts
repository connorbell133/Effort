import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { emitKeypressEvents, type Key } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import type { BoardDetails, Client, ProjectionCheckoutAction as CheckoutAction } from "@effort/client-ts";
import { checkoutAgentText, checkoutLine, portfolioLines } from "./projectionOutput.ts";

type Bag = Record<string, any>;

type Page = "Inbox" | "Status" | "Checkouts" | "Checkout actions" | "Checkout result" | "PR" | "Parent" | "Settings" | "Recorders";
type Row = { kind: string; key: string; text: string; obj: Bag };
const row = (kind: string, key: string, text: string, obj: Bag): Row => ({ kind, key, text, obj });
const label = (p: Bag) => p.repo + "#" + p.n;

const prRow = (p: Bag) =>
  row(
    "pr",
    label(p),
    [label(p), p.tickets.join(","), p.state, p.ci, p.review, p.cell, p.title].filter(Boolean).join("  "),
    p,
  );
const blockRow = (b: Bag, kind = "block") =>
  row(
    kind,
    b.id,
    [
      b.folder,
      b.name,
      b.id.slice(-6),
      b.role,
      b.state,
      (b.tickets || []).join(","),
      b.prs?.[0] && label(b.prs[0]),
      [...(b.ports ?? []).map((n: number) => ":" + n), ...(b.holds ?? [])].join(" "),
      b.shared?.length ? "shared" : "",
      b.question || b.done || b.unfinished || b.now || b.task,
    ]
      .filter(Boolean)
      .join("  "),
    b,
  );
const clean = (text: unknown) =>
  stripVTControlCharacters(String(text ?? "")).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
const textRows = (lines: string[]) =>
  lines.flatMap((s) => s.split("\n")).map((s, i) => row("text", "line:" + i, s, {}));
export function boardRows(d: Bag, page: "Inbox" | "Status", old = false): Row[] {
  if (page === "Inbox")
    return [
      ...d.merge.map((p: Bag) => ({ ...prRow(p), text: "MERGE  " + prRow(p).text })),
      ...d.asks.map((b: Bag) => row("ask", b.id, "ASK    " + b.name + "   " + b.question, b)),
      ...d.done.map((b: Bag) => row("done", b.id, "DONE   " + b.name + "   " + b.done, b)),
    ];
  const blocks = (d.blocks as Bag[])
    .filter((b) => b.role !== "cockpit")
    .sort(
      (a, b) =>
        Number(b.role === "orchestrator") - Number(a.role === "orchestrator") ||
        String(a.folder).localeCompare(b.folder) ||
        a.name.localeCompare(b.name),
    );
  return [
    ...d.progress.map((p: Bag) =>
      row(
        "parent",
        p.id,
        "Parent  " +
          p.id +
          "  " +
          p.children.filter((c: Bag) => c.stage === "done").length +
          "/" +
          p.children.length +
          " done  " +
          p.title,
        p,
      ),
    ),
    ...blocks.map((b) => blockRow(b)),
    ...d.prs.filter((p: Bag) => old || p.recent).map(prRow),
  ];
}

function checkoutRows(d: Bag): Row[] {
  const blocks = new Map((d.blocks as Bag[]).map(b => [b.id, b]));
  const tree = d.checkoutTree as BoardDetails["checkoutTree"];
  return tree.flatMap((checkout, index) => {
    const text = checkoutLine(checkout, false);
    if (checkout.kind === "fold") return [row("fold", checkout.key,
      text + (checkout.open ? " (Enter folds them)" : " (Enter shows them)"), checkout)];
    const under = (checkout.depth ? checkout.rails.slice(1).map(on => on ? "│  " : "   ").join("") +
      (checkout.last ? "   " : "│  ") : "") + ((tree[index + 1]?.depth ?? 0) > checkout.depth ? "│   " : "    ");
    return [row("checkout", checkout.key, text, checkout),
      ...checkout.agents.map(agent => row("block", agent.id, under + checkoutAgentText(agent),
        blocks.get(agent.id) ?? { id: agent.id, name: agent.name }))];
  });
}
// Primary, foreground and background for the built-in names accepted in effort configs.
const palettes: Record<string, string[]> = {
  "textual-dark": ["0178d4", "e0e0e0", "121212"],
  "textual-light": ["004578", "212121", "e0e0e0"],
  nord: ["88c0d0", "d8dee9", "2e3440"],
  gruvbox: ["85a598", "ebdbb2", "282828"],
  "catppuccin-mocha": ["f5c2e7", "cdd6f4", "181825"],
  "catppuccin-latte": ["8839ef", "4c4f69", "eff1f5"],
  "catppuccin-frappe": ["ca9ee6", "c6d0f5", "303446"],
  "catppuccin-macchiato": ["c6a0f6", "cad3f5", "24273a"],
  dracula: ["bd93f9", "f8f8f2", "282a36"],
  "tokyo-night": ["bb9af7", "a9b1d6", "1a1b26"],
  monokai: ["ae81ff", "f8f8f2", "272822"],
  flexoki: ["205ea6", "cecdc3", "100f0f"],
  "solarized-light": ["268bd2", "586e75", "fdf6e3"],
  "solarized-dark": ["268bd2", "93a1a1", "002b36"],
  "rose-pine": ["c4a7e7", "e0def4", "191724"],
  "rose-pine-moon": ["c4a7e7", "e0def4", "232136"],
  "rose-pine-dawn": ["907aa9", "575279", "faf4ed"],
  "atom-one-dark": ["61afef", "abb2bf", "282c34"],
  "atom-one-light": ["4078f2", "383a42", "fafafa"],
};
function theme(name = "tokyo-night") {
  if (name === "ansi-dark" || name === "ansi-light") return { normal: "\x1b[0m", primary: "\x1b[34m" };
  const [accent, fg, bg] = palettes[name] || palettes["tokyo-night"];
  const color = (mode: number, hex: string) =>
    "\x1b[" +
    mode +
    ";2;" +
    hex
      .match(/../g)!
      .map((c) => parseInt(c, 16))
      .join(";") +
    "m";
  return { normal: "\x1b[0m" + color(38, fg) + color(48, bg), primary: color(38, accent) };
}

const help: Record<Page, string> = {
  Inbox: "↑↓ choose  Enter open  e reply  d dismiss  m merge page  2 status  3 checkouts  q quit",
  Status:
    "↑↓ choose  Enter open  v preview  a older PRs  k kick off  b burst  c config  S settings  Q recorders  s detach  x retire  3 checkouts",
  Checkouts: "↑↓ choose  Enter checkout actions / jump / show finished  1 inbox  2 status  q quit",
  "Checkout actions": "↑↓ choose  Enter select action  Esc back",
  "Checkout result": "↑↓ scroll  Esc back",
  PR: "Esc back  m merge page  v proof  b design files  R record  j block",
  Parent: "Esc back  ↑↓ choose  Enter PR details",
  Settings: "Esc back  ↑↓ choose  c edit  g edit globally  p problems",
  Recorders: "Esc back  ↑↓ choose  R record  A toggle automatic  o open  j jump  y copy",
};

function terminalBoard(detail: BoardDetails): Bag {
  const blocks = detail.blocks.map(b => ({ ...b, signal: b.signalAt ? { at: b.signalAt } : null }));
  const byId = new Map(blocks.map(b => [b.id, b]));
  const prs = (detail.prs ?? []).map(pr => ({
    ...pr, rec: pr.proof, block: pr.block && byId.get(pr.block),
    linear: pr.linear.map(name => ({ name })),
  }));
  const byUrl = new Map(prs.map(pr => [pr.url, pr]));
  const byPr = new Map(prs.map(pr => [pr.repo + "#" + pr.n, pr]));
  for (const b of blocks) b.prs = b.prs.map(pr => byPr.get(pr.repo + "#" + pr.n) ?? pr);
  return {
    sid: detail.sessionId, session: detail.session, engine: detail.engine, prs_stale: detail.prsStale, theme: detail.theme,
    at: detail.revision.observedAt, revision: detail.revision, blocks, prs, checkouts: detail.checkouts,
    checkoutTree: detail.checkoutTree ?? [], checkoutActions: detail.checkoutActions,
    recorder: detail.recorder, recorders: blocks.filter(b => b.role === "recorder"),
    agent_blocks: detail.agents.flatMap(id => byId.get(id) ?? []),
    asks: detail.asks.flatMap(id => byId.get(id) ?? []), done: detail.done.flatMap(id => byId.get(id) ?? []),
    merge: detail.merge.flatMap(pr => byUrl.get(pr.url) ?? []),
    progress: detail.progress.map(parent => ({
      ...parent, children: parent.children.map(child => ({ ...child, pr: child.pr && byUrl.get(child.pr) })),
    })),
  };
}

export async function runBoardTui(client: Client, effort: string): Promise<void> {
  const input = process.stdin,
    output = process.stdout;
  if (!input.isTTY || !output.isTTY) throw new Error("tui needs an interactive terminal");
  let d: Bag | null = null,
    page: Page = "Inbox",
    selection = 0,
    selectedKey = "",
    status = "Loading…";
  let old = false,
    preview = false,
    onlyProblems = false,
    modal: Bag | null = null;
  const unfolded = new Set<string>();
  const stack: { page: Page; modal: Bag | null; selection: number; key: string }[] = [];
  let settingRows: Bag[] = [],
    entries: Row[] = [],
    checkRows: Bag[] = [],
    briefRows: string[] = [],
    designFiles: string[] = [],
    historyRows: string[][] = [],
    selectedRecorder = "";
  let prompt: { kind: string; value: string; block?: Bag; checkout?: { action: CheckoutAction; path: string } } | null = null;
  let screenId = "",
    screenText = "",
    portfolio = "",
    firstVisible = 0,
    visibleCount = 0;
  let screenTimer: NodeJS.Timeout | undefined,
    portfolioTimer: NodeJS.Timeout | undefined,
    screenBusy = false;
  let retiring = "", retireAt = 0, quitAt = 0, closed = false;
  let refreshTimer: NodeJS.Timeout | undefined, busy: Promise<void> | undefined, queued = false;
  const stopping = new AbortController();
  const signal = stopping.signal;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const message = (s: unknown) => {
    status = String(s);
    draw();
  };
  const clip = (s: string) =>
    clean(s)
      .replaceAll("\n", " ")
      .slice(0, Math.max(10, (output.columns || 80) - 1));
  const current = () => entries[selection];
  const block = (): Bag | undefined => {
    const r = current();
    return page === "PR"
      ? modal?.block
      : ["block", "rec", "ask", "done"].includes(r?.kind)
        ? r.obj
        : r?.kind === "pr"
          ? r.obj.block
          : undefined;
  };
  const pr = (): Bag | undefined =>
    page === "PR" ? modal || undefined : current()?.kind === "pr" ? current().obj : current()?.obj?.prs?.[0];
  const orch = () => {
    const o = d?.agent_blocks.find((b: Bag) => b.role === "orchestrator");
    if (!o) throw Error("No orchestrator block in this effort");
    return o;
  };
  async function cli(...args: string[]) {
    try {
      const launcher = ["../bin/rex-effort", "../../../bin/rex-effort"]
        .map(path => new URL(path, import.meta.url)).find(path => existsSync(path));
      if (!launcher) throw Error("The Effort CLI launcher is missing. Reinstall Effort.");
      const result = await promisify(execFile)(process.execPath,
        [fileURLToPath(launcher), "-e", effort, ...args], { maxBuffer: 8 << 20, signal });
      return result.stdout.trim();
    } catch (error) {
      throw Error((error as { stderr?: string }).stderr?.trim() || (error as Error).message, { cause: error });
    }
  }
  const open = (target: string) => spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [target], { stdio: "ignore" });
  const screen = (b: Bag) => b.id === screenId ? screenText : "";
  async function previewTick() {
    const b = block();
    if (!b || screenBusy || closed || !client.ready("terminal.capture") ||
        !(page === "Inbox" || page === "PR" || (page === "Status" && preview))) return;
    screenBusy = true;
    try {
      const result = await client.requestEngine("terminal.capture", { effort, block: b.id, lines: 8 }, signal);
      if (!client.up() || result.block !== b.id) return;
      screenText = result.text;
      screenId = b.id;
      draw();
    } catch { /* The selection might have closed. Keep its last screen. */ }
    finally { screenBusy = false; }
  }
  async function portfolioTick() {
    if (!client.ready("portfolio.programs")) return;
    try {
      const rows = await client.requestEngine("portfolio.programs", {}, signal);
      if (client.up()) portfolio = portfolioLines(rows).map(line => line.trim()).join("  │  ");
      draw();
    } catch { /* Keep the current portfolio while sessions reconnect. */ }
  }
  function draw() {
    if (closed) return;
    let details: string[] = [];
    if (d) {
      if (page === "Inbox" || page === "Status") {
        entries = boardRows(d, page, old);
        if (page === "Status" && preview) entries = entries.filter((r) => r.kind !== "pr");
      }
      if (page === "Checkouts") entries = checkoutRows(d);
      if (page === "Checkout actions" && modal) {
        const actions: CheckoutAction[] = d.checkoutActions?.[modal.path] ?? [];
        entries = actions.map(action => row("checkout-action", action.id, action.label + "  " + action.description, { action }));
        details = [modal.path];
      }
      if (page === "Checkout result" && modal) entries = textRows([modal.text]);
      if (page === "Parent")
        entries = (modal?.children || []).map((c: Bag) =>
          row(
            c.pr ? "pr" : "child",
            c.id,
            [c.id, c.stage, c.pr && label(c.pr), c.pr?.ci, c.pr?.cell, c.pr?.block?.name, c.title]
              .filter(Boolean)
              .join("  "),
            c.pr || c,
          ),
        );
      if (page === "Settings")
        entries = settingRows
          .filter((r) => !onlyProblems || r.problem)
          .map((r) =>
            row("setting", r.key, [r.area, r.key, r.source, JSON.stringify(r.value), r.problem].join("  "), r),
          );
      if (page === "Recorders" && d.recorder) {
        const rc = d.recorder;
        entries = [
          ...d.recorders.map((b: Bag) => blockRow(b, "rec")),
          ...d.prs
            .filter(
              (p: Bag) => p.state === "OPEN" && (!rc.repos.length || rc.repos.includes(p.repo)) && /^(none|stale|asked|retake|BLOCKED)/.test(p.cell),
            )
            .map(prRow),
          ...historyRows.map(([n, t, s, r, url], i) =>
            row("history", "history" + i, ["#" + n, t, s, r, url].join("  "), { url }),
          ),
        ];
        details = [
          rc.request,
          "Automatic recording " +
            (rc.auto ? "on" : "off") +
            " · " +
            rc.setup +
            " · " +
            rc.idle.length +
            " idle",
        ];
      }
      if (page === "PR" && modal) {
        const p = modal;
        const changed = p.changed ?? [];
        entries = textRows([
          label(p) + "  " + p.title,
          p.url,
          p.branch + " @ " + p.head.slice(0, 10) + "  " + (p.worktree || ""),
          [p.state, p.ci, p.review, p.cell, ...(p.linear || []).map((l: Bag) => l.name)].filter(Boolean).join("  "),
          ...(p.rec ? [p.rec.url] : []),
          ...changed.map((f: string) => "Changed since proof  " + f),
          ...checkRows.map((c) => c.bucket + "  " + c.name),
          ...briefRows,
          ...designFiles,
          ...(p.block ? [p.block.name, screen(p.block)] : []),
        ]);
      }
    }
    if (selectedKey) {
      const i = entries.findIndex((r) => r.kind + ":" + r.key === selectedKey);
      if (i >= 0) selection = i;
    }
    selection = Math.max(0, Math.min(entries.length - 1, selection));
    const r = current();
    selectedKey = r ? r.kind + ":" + r.key : "";
    if (r?.kind === "rec") selectedRecorder = r.key;
    if (page === "Inbox" && r?.kind === "pr") details = [r.obj.url, r.obj.title, r.obj.cell];
    else if ((page === "Inbox" || (page === "Status" && preview)) && block())
      details = [block()!.name, ...String(screen(block()!)).split("\n").slice(-7)];
    else if (r?.kind === "setting") details = [JSON.stringify(r.obj.value), r.obj.problem].filter(Boolean);
    const height = Math.max(3, (output.rows || 24) - 7 - Math.min(8, details.length));
    const from = Math.max(0, Math.min(selection - Math.floor(height / 2), entries.length - height));
    const head = [
      effort,
      page,
      !client.up() ? "engine disconnected" : d?.engine && "engine " + d.engine,
      d &&
        d.asks.length +
          " asks  " +
          d.merge.length +
          " ready  " +
          d.agent_blocks.filter((b: Bag) => b.state === "working").length +
          " working",
    ]
      .filter(Boolean)
      .join("  ·  ");
    firstVisible = from;
    visibleCount = Math.min(height, entries.length - from);
    const colors = theme(d?.theme);
    const lines = [colors.primary + "\x1b[1m" + clip(head) + colors.normal, clip(help[page]), clip(portfolio), ""];

    for (const [i, item] of entries.slice(from, from + height).entries()) {
      const here = from + i === selection;
      lines.push((here ? "\x1b[7m" : "") + clip((here ? "› " : "  ") + item.text) + (here ? colors.normal : ""));
    }
    if (!entries.length) lines.push(page === "Inbox" && d ? "Nothing needs you" : "—");
    lines.push("", ...details.slice(0, 8).map(clip), clip(prompt ? prompt.kind + " › " + prompt.value : status));
    output.write(colors.normal + "\x1b[H" + lines.map((l) => "\x1b[2K" + l).join("\r\n") + "\x1b[J");
  }
  function select(i: number) {
    selection = i;
    selectedKey = "";
    draw();
  }
  function switchPage(next: Page, obj: Bag | null = null) {
    if (next !== "Status" && next !== "Inbox" && next !== "Checkouts") stack.push({ page, modal, selection, key: selectedKey });
    else stack.length = 0;
    page = next;
    modal = obj;
    if (next === "Settings") void refresh();
    select(0);
  }

  function refresh() {
    if (closed || !client.ready("board.details")) return;
    queued = true;
    busy ??= Promise.resolve().then(async () => {
      while (queued && !closed && client.up()) {
        queued = false;
        try {
          const snapshot = await client.requestEngine("board.details", { effort, expanded: [...unfolded] }, signal);
          if (closed || !client.up() || snapshot.revision.host !== "local") continue;
          const prior = d?.revision;
          if (prior?.epoch === snapshot.revision.epoch && prior.sequence > snapshot.revision.sequence) continue;
          d = terminalBoard(snapshot);
          if (page === "Settings") settingRows = await client.requestEngine("settings", { effort }, signal);
          if (page === "Recorders") historyRows = await client.requestEngine("board.recordingHistory", { effort }, signal);
          if (page === "PR" && modal) modal = d.prs.find((p: Bag) => label(p) === label(modal!)) || modal;
          const linear = snapshot.workSources?.linear;
          status = snapshot.prsStale || (linear && ["stale", "unavailable", "disconnected"].includes(linear)
            ? "Linear " + linear : "Updated " + new Date(snapshot.revision.observedAt).toLocaleTimeString());
        } catch (error) {
          status = (error as Error).message;
        }
        draw();
      }
    }).finally(() => { busy = undefined; });
    return busy;
  }

  async function showPr(p: Bag) {
    checkRows = [];
    designFiles = [];
    briefRows = [];
    switchPage("PR", p);
    const result = await client.requestEngine("board.prDetails", { effort, repo: p.repo, n: p.n }, signal);
    if (page === "PR" && modal && label(modal) === label(p)) {
      checkRows = result.checks;
      briefRows = result.briefs;
      designFiles = result.designFiles;
      draw();
    }
  }
  const focus = (b: Bag) => client.requestEngine("board.focus", { effort, block: b.id }, signal);
  const handleItem = (b: Bag, kind: "ask" | "done", reply?: string) => client.requestEngine("board.itemAction", {
    effort, block: b.id, kind, reply,
    expected: (kind === "ask" ? b.questionKey : undefined) || b.signal?.at || (kind === "ask" ? b.question : b.done),
  }, signal);
  async function submit() {
    const box = prompt;
    prompt = null;
    if (!box || !box.value.trim()) return;
    const value = box.value.trim();
    if (box.checkout) {
      const { action, path } = box.checkout;
      if (action.confirm && !/^y(?:es)?$/i.test(value)) return;
      let result: string;
      try {
        const checkout = d?.checkouts.find((c: Bag) => c.path === path);
        if (!checkout) throw Error("That checkout is no longer present.");
        const expected = { main: checkout.main, branch: checkout.branch ?? null, head: checkout.head ?? null,
          parent: checkout.parent ?? null, baseCommit: checkout.base_commit ?? null, fork: checkout.fork ?? null };
        const outcome = await client.requestEngine("checkout.action", {
          effort, action: action.id, path, name: action.needsName ? value : undefined, expected,
        }, signal, { timeoutMs: action.id === "fork" ? 2_147_478_647 : 125_000 });
        result = outcome.text;
      } catch (error) {
        result = (error as Error).message;
      }
      await refresh();
      switchPage("Checkout result", { text: result });
      return;
    }
    if (box.kind === "Reply" && box.block) await handleItem(box.block, "ask", value);
    if (box.kind === "Kick off") {
      await client.requestEngine("board.kickoff", { effort, block: orch().id, ticket: value }, signal);
    }
    if (box.kind === "Burst") {
      const args = splitArgs(value);
      if (!args.some((s) => s === "--repo" || s === "--dir" || /^--(repo|dir)=/.test(s)))
        args.unshift("--repo", orch().cwd);
      message(await cli("burst", ...args));
    }
    if (box.kind === "Config") {
      const glob = value.startsWith("--global "),
        raw = glob ? value.slice(9).trimStart() : value;
      const m = /^(\S+)(?:\s+([\s\S]+))?$/.exec(raw)!;
      const key = glob ? m[1].replace(/^burst\./, "") : m[1];
      message(await cli("config", m[2] ? "set" : "unset", key, ...(m[2] ? [m[2]] : []), ...(glob ? ["--global"] : [])));
    }
    await refresh();
  }
  function copyRef() {
    const r = current(),
      id = ["block", "rec", "ask", "done"].includes(r?.kind) ? r.obj.id : page === "PR" ? modal?.url : r?.obj.url;
    if (!id) return;
    spawnSync("pbcopy", { input: id });
    output.write("\x1b]52;c;" + Buffer.from(id).toString("base64") + "\x07");
    message("Copied " + id);
  }
  async function keypress(text: string, key: Key) {
    if (closed) return;
    if (key.ctrl && key.name === "c") {
      finish();
      return;
    }
    if (prompt) {
      if (key.name === "escape") prompt = null;
      else if (key.name === "return") await submit();
      else if (key.name === "backspace") prompt.value = Array.from(prompt.value).slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") prompt.value = "";
      else if (!key.ctrl && !key.meta && text && !text.startsWith("\x1b")) prompt.value += text;
      draw();
      return;
    }
    if (text === "q") {
      if (Date.now() - quitAt < 3000) finish();
      else {
        quitAt = Date.now();
        message("Press q again to close the Board");
      }
      return;
    }
    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      key.name === "tab" ||
      key.name === "home" ||
      key.name === "end"
    ) {
      const step = key.name.startsWith("page") ? Math.max(4, (output.rows || 24) - 8) : 1;
      select(
        key.name === "home"
          ? 0
          : key.name === "end"
            ? entries.length - 1
            : selection + (["up", "pageup"].includes(key.name) || key.shift ? -step : step),
      );
      return;
    }
    if (key.name === "escape") {
      const last = stack.pop();
      page = last?.page || "Inbox";
      modal = last?.modal || null;
      selection = last?.selection || 0;
      selectedKey = last?.key || "";
      draw();
      return;
    }
    if (text === "r") {
      await refresh();
      return;
    }
    if (!d) return;
    const r = current(),
      b = block(),
      p = pr();
    if (text === "1" || text === "2" || text === "3") {
      switchPage(text === "1" ? "Inbox" : text === "2" ? "Status" : "Checkouts");
      return;
    }
    if (key.name === "return") {
      if (page === "Checkouts" && r?.kind === "checkout") {
        switchPage("Checkout actions", { path: r.obj.path });
      } else if (page === "Checkout actions" && r?.kind === "checkout-action" && modal) {
        const action = r.obj.action as CheckoutAction;
        prompt = {
          kind: action.needsName ? "New checkout name" : action.label + " " + modal.path + "? [y/N]",
          value: "",
          checkout: { action, path: modal.path },
        };
        draw();
      } else if (r?.kind === "fold") {
        if (r.obj.open) unfolded.delete(r.obj.parentKey);
        else unfolded.add(r.obj.parentKey);
        await refresh();
      } else if (r?.kind === "parent") switchPage("Parent", r.obj);
      else if (r?.kind === "pr") await showPr(r.obj);
      else if (b) await focus(b);
      return;
    }
    if (text === "j" && b) await focus(b);
    if (text === "m" && p) open(p.url);
    if (text === "y") copyRef();
    if (text === "v") {
      if (page === "PR") {
        if (p?.rec) open(p.rec.url);
      } else {
        preview = !preview;
        const target = b?.id;
        switchPage("Status");
        if (target) select(entries.findIndex((x) => x.key === target));
      }
    }
    if (text === "a") {
      old = !old;
      draw();
    }
    if (text === "e" && r?.kind === "ask") prompt = { kind: "Reply", value: "", block: r.obj };
    if (text === "k") prompt = { kind: "Kick off", value: "" };
    if (text === "b") {
      if (page === "PR") {
        for (const path of designFiles) open(path);
      } else prompt = { kind: "Burst", value: "" };
    }
    if (text === "c" || (page === "Settings" && text === "g")) {
      const name = page === "Settings" ? r?.key : "";
      if (text === "g" && !name?.startsWith("burst.")) throw Error("This setting belongs to the effort");
      prompt = { kind: "Config", value: (text === "g" ? "--global " : "") + (name ? name + " " : "") };
    }
    if (text === "S") switchPage("Settings");
    if (page === "Settings" && text === "p") {
      onlyProblems = !onlyProblems;
      select(0);
    }
    if (text === "d" && ["ask", "done"].includes(r?.kind)) {
      await handleItem(r.obj, r.kind as "ask" | "done");
      await refresh();
    }
    if (text === "x" && b) {
      if (b.state === "working" || ["cockpit", "orchestrator"].includes(b.role))
        throw Error("Cannot retire " + b.name + " (" + b.role + ", " + b.state + ")");
      if (retiring === b.id && Date.now() - retireAt < 5000) {
        retiring = "";
        message(await cli("retire", b.id, "--yes"));
        await refresh();
      } else {
        retiring = b.id;
        retireAt = Date.now();
        message("Press x again to archive and close " + b.name);
      }
    }
    if (text === "s") {
      message(await cli("detach"));
      await refresh();
    }
    if (text === "Q") {
      if (!d.recorder) throw Error("No recorder configured for this effort");
      switchPage("Recorders");
      await refresh();
    }
    if (page === "Recorders" && text === "A") {
      await cli("config", "set", "recorder.auto", String(!d.recorder.auto));
      await refresh();
    }
    if (page === "Recorders" && text === "o") {
      const url = r?.obj.url;
      if (url && /^https?:\/\//.test(url)) open(url);
    }
    if (text === "R" && p) {
      if (!d.recorder) throw Error("No recorder configured for this effort");
      const result = await client.requestEngine("recorder.request", {
        effort, pr: label(p), recorder: d.recorder.idle.includes(selectedRecorder) ? selectedRecorder : undefined,
        requestId: randomUUID(), viaOrchestrator: d.recorder.setup !== "self",
      }, signal);
      message(result.message);
      await refresh();
    }
    draw();
  }
  let keys = Promise.resolve();
  const keyHandler = (s: string, k: Key) => {
    keys = keys.then(() => keypress(s, k)).catch((e) => message(e instanceof Error ? e.message : e));
  };
  const stop = () => finish();
  const keyboard = new PassThrough();
  const decoder = new StringDecoder("utf8");
  let carry = "",
    partial: NodeJS.Timeout | undefined;
  function handleMouse(button: number, y: number) {
    if (button === 64 || button === 65) {
      select(selection + (button === 64 ? -3 : 3));
      return;
    }
    const i = y - 5; // header, shortcuts, portfolio and separator precede the table
    if (i < 0 || i >= visibleCount || prompt) return;
    select(firstVisible + i);
    if ((button & 3) === 2) copyRef();
  }
  function terminalData(chunk: Buffer | string) {
    clearTimeout(partial);
    carry += typeof chunk === "string" ? chunk : decoder.write(chunk);
    const mouse = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let last = 0;
    for (const m of carry.matchAll(mouse)) {
      if (m.index > last) keyboard.write(carry.slice(last, m.index));
      if (m[4] === "M") handleMouse(Number(m[1]), Number(m[3]));
      last = m.index + m[0].length;
    }
    carry = carry.slice(last);
    const prefix = carry.match(/\x1b(?:\[(?:<[\d;]*)?)?$/)?.[0] || "";
    if (carry.length > prefix.length) keyboard.write(carry.slice(0, carry.length - prefix.length));
    carry = prefix;
    if (carry)
      partial = setTimeout(() => {
        keyboard.write(carry);
        carry = "";
      }, 35);
  }
  const before = input.isRaw;
  const unsubscribe = client.subscribe({
    onConnectionState(state) {
      if (state === "ready") {
        void refresh();
        void portfolioTick();
      } else draw();
    },
    onPatch(patch) {
      if ("effort" in patch && patch.effort === effort) void refresh();
    },
  });
  try {
    emitKeypressEvents(keyboard);
    keyboard.on("keypress", keyHandler);
    input.setRawMode(true);
    input.on("data", terminalData);
    input.resume();
    input.once("end", stop);
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    output.on("resize", draw);
    output.write("\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h");
    draw();
    screenTimer = setInterval(() => void previewTick(), 2000);
    portfolioTimer = setInterval(() => void portfolioTick(), 120000);
    void refresh();
    void portfolioTick();
    refreshTimer = setInterval(() => void refresh(), 3000);
    await done;
  } finally {
    closed = true;
    stopping.abort();
    unsubscribe();
    clearInterval(screenTimer);
    clearInterval(portfolioTimer);
    clearTimeout(partial);
    clearInterval(refreshTimer);
    keyboard.off("keypress", keyHandler);
    keyboard.destroy();
    input.off("data", terminalData);
    input.off("end", stop);
    input.setRawMode(!!before);
    input.pause();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    output.off("resize", draw);
    output.write("\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l");
  }
}

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let word = "",
    quote = "",
    begun = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if ((!quote || quote === '"') && c === "\\") {
      if (++i >= s.length) throw Error("No escaped character");
      if (quote && !['"', "\\"].includes(s[i]!)) word += "\\";
      word += s[i];
      begun = true;
    } else if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      begun = true;
    } else if (/^[ \t\r\n]$/.test(c)) {
      if (begun) out.push(word);
      begun = false;
      word = "";
    } else {
      word += c;
      begun = true;
    }
  }
  if (quote) throw Error("No closing quotation");
  if (begun) out.push(word);
  return out;
}
