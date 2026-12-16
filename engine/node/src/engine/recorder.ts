import type { RecordingResult, RecordingSuccess } from "../shared/finishOperations.ts";
import { actions, deliverText, loadState, record, sendText, updateState, writeJson, type Bag } from "./core.ts";
import { recordSentFor } from "../adapters/sentLedger.ts";
import { fill, starter } from "./burst.ts";

export function recorderConf(cfg: Bag, texts = starter.texts): Bag | null {
  if (!cfg.recorder || !Object.keys(cfg.recorder).length) return null;
  return {
    match: "^recorder",
    repos: [],
    auto: false,
    setup: "self",
    request: texts.record_request,
    done: "RECORDED",
    blocked: "RECORDER BLOCKED",
    proof_marker: cfg.proof_marker,
    ...cfg.recorder,
  };
}

export const covers = (rc: Bag | null, pr: Bag) => !!rc && (!rc.repos.length || rc.repos.includes(pr.repo));
const escaped = (s: string) => s.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
/** The key of a PR in state `requested`, holds and the action log: owner/repo#n. */
export const prKey = (pr: Bag) => pr.repo + "#" + pr.n;
/** What a recorder holds while it records a PR on a shared dev server (recorder.setup "orchestrator"). */
export const proofHold = (key: string) => "proof:" + key;
/** Harness prompt marks before a typed request on a recorder's screen: Codex `›`, Claude `>` or `❯`. */
const PROMPT = "[›>❯] ";
export class RecordingRefusal extends Error {}

const PR_SPEC = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/;

function age(date: string) {
  const m = Math.floor((Date.now() - Date.parse(date)) / 60000);
  return m < 60
    ? m + "m"
    : m < 1440
      ? Math.floor(m / 60) + "h" + String(m % 60).padStart(2, "0")
      : Math.floor(m / 1440) + "d";
}

export function recorderCell(rc: Bag | null, pr: Bag, st: Bag, recorders: Bag[], changed: string[]): [string, boolean] {
  if (!rc || !covers(rc, pr)) return ["n/a", false];
  if (pr.rec && !changed.length) return ["✓ " + pr.rec.sha.slice(0, 7), false];
  const req = st.requested?.[prKey(pr)];
  if (req && req.sha === pr.head) {
    if (req.result === "blocked") return ["BLOCKED", false];
    if (req.result === "recorded") return ["recorded " + age(req.answered || req.at), false];
    // Screen fallback: a recorder that printed its marker instead of running rex-effort record-blocked.
    const blocked = new RegExp(escaped(rc.blocked) + ".*#" + pr.n + "\\b");
    return [
      recorders.some((b) => blocked.test(b.screen)) ? "BLOCKED" : (pr.rec ? "retake asked " : "asked ") + age(req.at),
      false,
    ];
  }
  return [pr.rec ? "stale: " + changed.length + (changed.length === 1 ? " file" : " files") : "none", true];
}

/** A proof hold its recorder answered by printing its marker (rex-effort recorded failed): the marker after its last request. */
function printedAnswer(rc: Bag, r: Bag, hold: string) {
  const n = hold.slice(hold.lastIndexOf("#") + 1),
    screen: string = r.screen || "";
  const asked = screen.lastIndexOf(rc.request.split(/\s+/)[0] + " #" + n);
  const marker = new RegExp("(?:" + escaped(rc.done) + "|" + escaped(rc.blocked) + ")[^\\n]*#" + n + "\\b");
  return marker.test(screen.slice(Math.max(asked, 0)));
}

export const idle = (recorders: Bag[]) =>
  recorders.filter((r) => ["idle", "done"].includes(r.state) && !/Working \(/.test(r.screen));
const requestLine = (rc: Bag, pr: Bag) =>
  fill(rc.request, { n: pr.n, worktree: pr.worktree || "", tickets: pr.tickets.join(" "), repo: pr.repo });

/** texts.record_via_orchestrator: what the Board asks the orchestrator when recorders film a shared dev server. */
export function viaOrchestrator(pr: Bag, r: Bag, texts: Bag = starter.texts) {
  return fill(texts.record_via_orchestrator, {
    repo: pr.repo,
    n: pr.n,
    pr: prKey(pr),
    recorder: r.name,
    worktree: pr.worktree || "",
    head: pr.head.slice(0, 10),
  });
}

/**
 * The one request path: the Board's R, auto-record and `rex-effort record` all send through here.
 * It types the request into the recorder, notes it in state `requested` (keyed by PR, with the head it is for) and,
 * given the effort's config, records a `record` action in its action log.
 */
export function requestProof(
  rc: Bag,
  pr: Bag,
  r: Bag,
  st: Bag,
  dry = false,
  texts: Bag = starter.texts,
  cfg: Bag | null = null,
  by?: string | null,
  requestId?: string,
): string {
  let msg = requestLine(rc, pr);
  if (pr.rec) msg += fill(texts.record_retake, { since: pr.rec.sha.slice(0, 10), head: pr.head.slice(0, 10) });
  if (!dry) {
    const request = { sha: pr.head, at: new Date().toISOString(), recorder: r.name, block: r.id, dispatchId: requestId, dispatch: "pending" };
    st.requested[prKey(pr)] = request;
    // Callers hold the effort state lock. Commit the decision before typing anything into Rex.
    if (cfg?.state) writeJson(cfg.state, st);
    recordSentFor(cfg?.state, r.id, msg, { kind: "effort", purpose: "notice" });
    sendText(r.id, msg, r.app);
    if (cfg?._path) record(cfg, "record", {
      block: r.id, name: r.name, pr: prKey(pr), head: pr.head, text: msg, request_id: requestId,
      ...(by !== undefined ? { by } : {}),
    });
    request.dispatch = "sent";
  }
  return msg;
}

/** A PR named on the command line: 12, #12, or owner/repo#12. */
export function findPr(prs: Bag[], spec: string): Bag {
  const m = PR_SPEC.exec(spec.trim());
  if (!m) throw new RecordingRefusal(spec + ": expected a PR number or owner/repo#N");
  const hits = prs.filter((p) => String(p.n) === m[2] && (!m[1] || p.repo === m[1]));
  if (!hits.length) throw new RecordingRefusal("no PR " + spec + " in this effort's repositories");
  if (hits.length > 1) throw new RecordingRefusal(spec + " is in " + hits.map(prKey).join(" and ") + ": name the repo (owner/repo#N)");
  return hits[0]!;
}

/**
 * Ask for a recording of one PR: the Board's R and `rex-effort record`. `direct` sends the request to the recorder;
 * otherwise (the Board, recorder.setup "orchestrator") the orchestrator is asked to point the shared dev server and
 * then run `rex-effort record`, which comes back here direct. A direct request on a shared dev server holds the
 * recorder (`proof:owner/repo#n`) until it answers, and refuses one that already holds another PR's proof.
 */
export function requestRecordingOutcome(cfg: Bag, d: Bag, p: Bag, opts: { recorder?: string; direct: boolean; by?: string | null; requestId?: string }): RecordingResult {
  const rc = d.recorder;
  if (!rc) throw new RecordingRefusal("No recorder configured for this effort (config recorder)");
  if (!covers(rc, p)) throw new RecordingRefusal(prKey(p) + " is not in recorder.repos");
  if (!p.worktree) throw new RecordingRefusal(prKey(p) + " has no local worktree to record from");
  const texts = d.conf?.texts || starter.texts;
  const otherProof = (r: Bag, mine: string[]) =>
    mine.find((h) => h.startsWith("proof:") && h !== proofHold(prKey(p)) && !printedAnswer(rc, r, h));
  let target: Bag | undefined;
  if (opts.recorder) {
    const spec = opts.recorder;
    target = d.recorders.find((b: Bag) => b.name === spec || b.id === spec || (spec.length >= 6 && b.id.endsWith(spec)));
    if (!target)
      throw new RecordingRefusal("no recorder " + spec + " (recorders: " + (d.recorders.map((b: Bag) => b.name).join(", ") || "none") + ")");
    if (!idle([target]).length) throw new RecordingRefusal(target.name + " is busy: wait until it is idle");
  } else {
    // Prefer a recorder that holds no other PR's proof, so one still held does not block a free one.
    const holds = rc.setup === "orchestrator" ? loadState(cfg).holds : {};
    const free = idle(d.recorders);
    target = free.find((r) => !otherProof(r, holds[r.id] ?? [])) ?? free[0];
    if (!target) throw new RecordingRefusal("no idle recorder (rex-effort recorder-add starts one)");
  }
  if (!opts.direct) {
    const o = d.agent_blocks.find((b: Bag) => b.role === "orchestrator");
    if (!o) throw new RecordingRefusal("No orchestrator block in this effort");
    deliverText(cfg, o.id, viaOrchestrator(p, target, texts), o.app, { kind: "effort", purpose: "notice" });
    return { status: "requested", pr: prKey(p), recorder: target.name, message: "Recording requested through " + o.name };
  }
  const r = target;
  return updateState(cfg, (st) => {
    const prior = st.requested[prKey(p)];
    if (prior?.dispatch === "pending" && !prior.answered)
      return { status: "uncertain", message: "A previous request for " + prKey(p) + " may still be in the recorder's terminal." };
    if (rc.setup === "orchestrator") {
      const mine: string[] = st.holds[r.id] ?? [];
      const other = otherProof(r, mine);
      if (other)
        throw new RecordingRefusal(`${r.name} holds ${other}: it answers that one first (rex-effort recorded / record-blocked in its block), or rex-effort release ${r.name} ${other}`);
      const answered = (h: string) => h.startsWith("proof:") && printedAnswer(rc, r, h);
      st.holds[r.id] = [...new Set([...mine.filter((h) => !answered(h)), proofHold(prKey(p))])];
    }
    const line = requestProof(rc, p, r, st, false, texts, cfg, opts.by, opts.requestId);
    return { status: "requested", pr: prKey(p), recorder: r.name, message: "sent to " + r.name + ": " + line };
  });
}

/**
 * A recorder answers a request: `rex-effort recorded PR URL` or `rex-effort record-blocked PR WHY`, run in its block.
 * It is recorded in the action log (`recorded` / `record_blocked`), marks the request answered in state and drops
 * the recorder's proof hold. PR is N, #N or owner/repo#N; N alone is matched against this recorder's requests,
 * and refused when it is pending in two repos. Requests still pending come before answered ones, which stay in state.
 */
export function recorderAnswerOutcome(cfg: Bag, kind: "recorded" | "record_blocked", spec: string, text: string, by: Bag, requestId?: string): RecordingSuccess {
  const m = PR_SPEC.exec(spec.trim());
  if (!m) throw new RecordingRefusal(spec + ": expected a PR number or owner/repo#N");
  if (!text.trim()) throw new RecordingRefusal(kind === "recorded" ? "recorded: give the proof URL" : "record-blocked: say why");
  const key = updateState(cfg, (st) => {
    const all = Object.keys(st.requested).filter((k) => (m[1] ? k === m[1] + "#" + m[2] : k.endsWith("#" + m[2])));
    const pending = all.filter((k) => !st.requested[k].answered);
    const keys = pending.length ? pending : all;
    const ours = keys.filter((k) => st.requested[k].block === by.id || st.requested[k].recorder === by.name);
    const hits = ours.length ? ours : keys;
    if (hits.length > 1) throw new RecordingRefusal("#" + m[2] + " is in " + hits.join(" and ") + ": name the repo (owner/repo#N)");
    const key = hits[0] ?? (m[1] || "") + "#" + m[2];
    const req = st.requested[key];
    if (req)
      Object.assign(req, {
        result: kind === "recorded" ? "recorded" : "blocked",
        answered: new Date().toISOString(),
        answeredBy: by.id,
        detail: text.trim(),
      });
    if (st.holds[by.id]) {
      st.holds[by.id] = st.holds[by.id].filter((h: string) => h !== proofHold(key));
      if (!st.holds[by.id].length) delete st.holds[by.id];
    }
    return key;
  });
  const fields: Bag = { by: by.id, block: by.id, name: by.name, pr: key, request_id: requestId };
  if (kind === "recorded") fields.url = text.trim();
  else fields.text = text.trim();
  record(cfg, kind, fields);
  return {
    status: kind === "recorded" ? "recorded" : "blocked",
    pr: key,
    recorder: by.name,
    message: (kind === "recorded" ? "recorded " : "record-blocked recorded for ") + key + " by " + by.name,
  };
}

export function requestRecording(cfg: Bag, d: Bag, p: Bag, opts: { recorder?: string; direct: boolean }): string {
  const result = requestRecordingOutcome(cfg, d, p, opts);
  if (result.status !== "requested") throw new RecordingRefusal(result.message);
  return result.message;
}

export function recorderAnswer(cfg: Bag, kind: "recorded" | "record_blocked", spec: string, text: string, by: Bag): string {
  return recorderAnswerOutcome(cfg, kind, spec, text, by).message;
}

/** The effort's recorder actions (`record`, `recorded`, `record_blocked`), oldest first. */
export const recorderLog = (cfg: Bag) =>
  cfg._path ? actions(cfg, null).filter((a) => ["record", "recorded", "record_blocked"].includes(a.action)) : [];

/**
 * Every recording request and its result, newest first: [pr, tickets, status, recorder, url-or-why].
 * The action log comes first (`record`, `recorded`, `record_blocked`); a recorder's screen is read as a fallback for
 * requests and answers the log does not have (typed by hand, or a recorder that printed its marker).
 */
export function history(
  rc: Bag,
  recorders: Bag[],
  capture: (id: string) => string,
  prs: Bag[],
  log: Bag[] = [],
): string[][] {
  const rows: string[][] = [];
  const num = (key: string) => key.slice(key.lastIndexOf("#") + 1);
  const tickets = (key: string) => prs.find((p) => prKey(p) === key)?.tickets.join(",") ?? "";
  const answers = log.filter((x) => ["recorded", "record_blocked"].includes(x.action));
  const used = new Set<Bag>();
  // The newest logged request per PR number and recorder, which a printed marker on its screen may answer.
  const latest = new Map<string, string[]>();
  log.forEach((a, i) => {
    if (a.action !== "record") return;
    const answer = answers.find((x) => !used.has(x) && log.indexOf(x) > i && x.pr === a.pr && x.block === a.block);
    if (answer) used.add(answer);
    const row = [
      num(a.pr),
      tickets(a.pr),
      answer?.action === "recorded" ? "recorded" : answer ? "blocked" : "in progress",
      a.name,
      answer?.url || answer?.text?.slice(0, 80) || "",
    ];
    rows.push(row);
    latest.set(row[0] + " " + a.name, row);
  });
  // An answer to a request the log does not have (typed by hand).
  for (const x of answers.filter((x) => !used.has(x)))
    rows.push([
      num(x.pr),
      tickets(x.pr),
      x.action === "recorded" ? "recorded" : "blocked",
      x.name,
      x.url || x.text?.slice(0, 80) || "",
    ]);
  const logged = new Set(rows.map((r) => r[0] + " " + r[3]));
  for (const r of recorders) {
    const screen = capture(r.id);
    const pattern = new RegExp(
      "^" + PROMPT + escaped(rc.request.split(/\s+/)[0]) + " #(\\d+)[ \\t]+(\\S+)[ \\t]*([^\\n(]*)",
      "gm",
    );
    // The screen's last result for a logged request: a recorder that printed its marker instead of answering.
    const printed = new Map<string, [string, string]>();
    for (const match of screen.matchAll(pattern)) {
      const n = match[1]!;
      const tail = screen.slice(match.index + match[0].length);
      // The next typed message ends this request; an empty input prompt does not.
      const next = tail.search(new RegExp("^" + PROMPT + "\\S", "m")),
        body = next < 0 ? tail : tail.slice(0, next);
      const done = body.match(new RegExp(escaped(rc.done) + " #" + n + "\\s+(\\S+)"));
      const blocked = body.match(new RegExp(escaped(rc.blocked) + "[^\\n]*"));
      if (logged.has(n + " " + r.name)) {
        printed.set(n + " " + r.name, done ? ["recorded", done[1]!] : blocked ? ["blocked", blocked[0].slice(0, 80)] : ["", ""]);
        continue;
      }
      rows.push([
        n,
        match[3]!.trim(),
        done ? "recorded" : blocked ? "blocked" : next < 0 ? "in progress" : "no result",
        r.name,
        done?.[1] || blocked?.[0].slice(0, 80) || "",
      ]);
    }
    for (const [key, [status, detail]] of printed) {
      const row = latest.get(key);
      if (status && row?.[2] === "in progress") [row[2], row[4]] = [status, detail];
    }
  }
  for (const p of prs) {
    if (p.rec && !rows.some((r) => r[0] === String(p.n) && r[2] === "recorded"))
      rows.unshift([String(p.n), p.tickets.join(","), "recorded", "-", p.rec.url]);
  }
  return rows.reverse();
}
