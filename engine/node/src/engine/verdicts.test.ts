import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bag } from "./core.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-verdicts-test-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
const { defaults, loadState } = await import("./core.ts");
const { lastDone, putVerdict, verdictMark } = await import("./verdicts.ts");
const { signals, inbox } = await import("./model.ts");
const { starter } = await import("./burst.ts");
test.after(() => rmSync(scratch, { recursive: true, force: true }));

test("accepting records the verdict and marks the judged DONE seen; rejecting clears the nudge count", () => {
  const st = loadState({ state: join(scratch, "none.json") });
  st.nudged.b1 = { n: 2, at: "2026-01-01T00:00:00Z" };
  const done = { action: "done", by: "b1", at: "2026-01-01T01:00:00Z", text: "PR open" };
  const v = putVerdict(st, "b1", "accepted", "checked the diff", done, "orch", "2026-01-01T02:00:00Z");
  assert.deepEqual(v, { verdict: "accepted", text: "checked the diff", at: "2026-01-01T02:00:00Z", round: 0, done: done.at, by: "orch" });
  assert.equal(st.done_seen.b1, done.at);
  assert.equal(st.nudged.b1.n, 2);
  putVerdict(st, "b1", "rejected", "no tests", null, "orch");
  assert.equal(st.verdicts.b1.verdict, "rejected");
  assert.equal(st.verdicts.b1.done, null);
  assert.equal(st.nudged.b1, undefined);
});

test("the last DONE is the block's own, and a DONE after the verdict is new work to judge", () => {
  const log = [
    { action: "done", by: "b1", at: "1", text: "a" },
    { action: "done", by: "b2", at: "2", text: "b" },
    { action: "ask", by: "b1", at: "3", text: "?" },
  ];
  assert.equal(lastDone(log, "b1")?.text, "a");
  assert.equal(lastDone(log, "b3"), null);
  const verdict = { verdict: "rejected", text: "no tests", at: "2026-01-01T02:00:00Z" };
  assert.equal(verdictMark({ verdict }), "REJ");
  assert.equal(verdictMark({ verdict: { ...verdict, verdict: "accepted" } }), "ACC");
  assert.equal(verdictMark({ verdict, signal: { action: "done", at: "2026-01-01T01:00:00Z" } }), "REJ");
  assert.equal(verdictMark({ verdict, signal: { action: "done", at: "2026-01-01T03:00:00Z" } }), "");
  assert.equal(verdictMark({}), "");
});

test("a rejection answers the block's DONE, and its next DONE carries what was missing into the inbox", () => {
  const cfg: Bag = { ...defaults, name: "v", session: "v", state: join(scratch, "v/state.json") };
  const st = loadState(cfg);
  const block = (): Bag => ({ id: "b1", name: "DEV-1", role: "agent", state: "idle", since: "2026-01-01T00:30:00Z", screen_done: "", screen_ask: "" });
  const done = { action: "done", by: "b1", block: "b1", name: "DEV-1", text: "finished", at: "2026-01-01T01:00:00Z" };
  const reject = { action: "reject", block: "b1", name: "DEV-1", text: "no tests", at: "2026-01-01T02:00:00Z" };
  let [b] = signals(cfg, [block()], st, false, [done]);
  assert.equal(b!.done, "finished");
  [b] = signals(cfg, [block()], st, false, [done, reject]);
  assert.equal(b!.done, "");
  const again = { ...done, text: "tests added", at: "2026-01-01T03:00:00Z" };
  [b] = signals(cfg, [block()], st, false, [done, reject, again]);
  assert.equal(b!.done, "tests added");
  b!.verdict = { verdict: "rejected", text: "no tests", at: reject.at, done: done.at, by: null };
  const rows = inbox({ merge: [], asks: [], done: [b] });
  assert.equal(rows[0]!.verdict.text, "no tests");
});

test("the rejection and follow-on texts are config, with the placeholders the engine fills", () => {
  assert.match(starter.texts.rejected, /\{missing\}/);
  assert.match(starter.texts.follows, /\{after\}.*\{checkout\}.*\{branch\}/s);
  assert.match(starter.texts.orchestrator, /rex-effort accept/);
});

test("accept pins live selection but explicitly recorded work remains reviewable", async () => {
  const { selectVerdict, verdictCommand } = await import("./verdicts.ts");
  const { updateState, actions } = await import("./core.ts");
  const cfg = { ...defaults, _path: join(scratch, "retire.json"), name: "retire",
    session: "session:retire", state: join(scratch, "retire", "state.json") };
  const id = "block:retire-abcdef";
  updateState(cfg, st => { st.archived[id] = { name: "task", cwd: scratch }; });
  const selected = selectVerdict(cfg, "accept", "task", "reviewed");
  assert.equal(selected.block, id);
  assert.equal(selected.expectedAvailability, "recorded");
  const accept = (expectation = selected) => verdictCommand(cfg, "accept", id, "reviewed",
    { callerBlock: "block:reviewer" }, expectation, () => []);
  // `invalid_request` is what tells a client that nothing was recorded.
  await assert.rejects(accept({ ...selected, expectedAvailability: "live" }), { code: "invalid_request", message: /availability changed/ });
  await assert.rejects(accept({ ...selected, expectedCheckout: join(scratch, "other") }), { code: "invalid_request", message: /checkout changed/ });
  assert.equal(loadState(cfg).verdicts[id], undefined);
  assert.equal(await accept(), "accepted task: reviewed");
  assert.equal(await accept(), "accepted task: reviewed");
  assert.equal(loadState(cfg).verdicts[id].by, "block:reviewer");
  assert.equal(actions(cfg, null).filter(row => row.action === "accept").length, 1);
});
