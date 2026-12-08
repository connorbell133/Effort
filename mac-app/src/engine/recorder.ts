import { sendText, type Bag } from "./core.ts";
import { fill } from "./burst.ts";

export function recorderConf(cfg: Bag): Bag | null {
  if (!cfg.recorder || !Object.keys(cfg.recorder).length) return null;
  return {
    match: "^recorder",
    repos: [],
    auto: false,
    setup: "self",
    request: "RECORD #{n} {worktree} {tickets}",
    done: "RECORDED",
    blocked: "RECORDER BLOCKED",
    proof_marker: cfg.proof_marker,
    ...cfg.recorder,
  };
}

export const covers = (rc: Bag | null, pr: Bag) => !!rc && (!rc.repos.length || rc.repos.includes(pr.repo));
const escaped = (s: string) => s.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");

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
  const req = st.requested?.[pr.repo + "#" + pr.n];
  if (req && req.sha === pr.head) {
    const blocked = new RegExp(escaped(rc.blocked) + ".*#" + pr.n + "\\b");
    return [
      recorders.some((b) => blocked.test(b.screen)) ? "BLOCKED" : (pr.rec ? "retake asked " : "asked ") + age(req.at),
      false,
    ];
  }
  return [pr.rec ? "stale: " + changed.length + (changed.length === 1 ? " file" : " files") : "none", true];
}

export const idle = (recorders: Bag[]) =>
  recorders.filter((r) => ["idle", "done"].includes(r.state) && !/Working \(/.test(r.screen));
const requestLine = (rc: Bag, pr: Bag) =>
  fill(rc.request, { n: pr.n, worktree: pr.worktree || "", tickets: pr.tickets.join(" "), repo: pr.repo });

export function viaOrchestrator(rc: Bag, pr: Bag, r: Bag) {
  return (
    "Please get proof for " +
    pr.repo +
    "#" +
    pr.n +
    ": point " +
    r.name +
    "'s dev server at " +
    pr.worktree +
    " (head " +
    pr.head.slice(0, 10) +
    "), then send " +
    r.name +
    ": " +
    requestLine(rc, pr)
  );
}

export function requestProof(rc: Bag, pr: Bag, r: Bag, st: Bag, dry = false): string {
  let msg = requestLine(rc, pr);
  if (pr.rec)
    msg += " (retake: product files changed since " + pr.rec.sha.slice(0, 10) + "; head " + pr.head.slice(0, 10) + ")";
  if (!dry) {
    sendText(r.id, msg, r.app);
    st.requested[pr.repo + "#" + pr.n] = { sha: pr.head, at: new Date().toISOString(), recorder: r.name };
  }
  return msg;
}

export function history(rc: Bag, recorders: Bag[], capture: (id: string) => string, prs: Bag[]): string[][] {
  const rows: string[][] = [];
  for (const r of recorders) {
    const screen = capture(r.id);
    const pattern = new RegExp(
      "^› " + escaped(rc.request.split(/\s+/)[0]) + " #(\\d+)[ \\t]+(\\S+)[ \\t]*([^\\n(]*)",
      "gm",
    );
    for (const match of screen.matchAll(pattern)) {
      const n = match[1],
        tail = screen.slice(match.index + match[0].length);
      const next = tail.search(/^› /m),
        body = next < 0 ? tail : tail.slice(0, next);
      const done = body.match(new RegExp(escaped(rc.done) + " #" + n + "\\s+(\\S+)"));
      const blocked = body.match(new RegExp(escaped(rc.blocked) + "[^\\n]*"));
      rows.push([
        n,
        match[3].trim(),
        done ? "recorded" : blocked ? "blocked" : next < 0 ? "in progress" : "no result",
        r.name,
        done?.[1] || blocked?.[0].slice(0, 80) || "",
      ]);
    }
  }
  for (const p of prs) {
    if (p.rec && !rows.some((r) => r[0] === String(p.n) && r[2] === "recorded"))
      rows.unshift([String(p.n), p.tickets.join(","), "recorded", "-", p.rec.url]);
  }
  return rows.reverse();
}
