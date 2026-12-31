import "./fixtures/scratchHome.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { actions, loadState, updateState, type Bag } from "./core.ts";
import { starter } from "./burst.ts";
import { lookupRecorderReceipt, runRecorderMutation } from "./recorderReceipts.ts";
import { runFinishOperation } from "./finishOperations.ts";
import {
  findPr,
  history,
  recorderAnswer,
  recorderCell,
  recorderConf,
  recorderLog,
  requestRecording,
  requestRecordingOutcome,
  viaOrchestrator,
} from "./recorder.ts";

/** A temp effort (config path + state) and a fake `rex` on PATH that logs what it is asked to type. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-recorder-"));
  const log = join(dir, "rex.log"),
    fake = join(dir, "rex");
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\n`);
  chmodSync(fake, 0o700);
  const path = process.env.PATH;
  process.env.PATH = dir + ":" + path;
  const cfg: Bag = { name: "fx", session: "FX", _path: join(dir, "fx.json"), state: join(dir, "state.json") };
  const typed = () => {
    try {
      return readFileSync(log, "utf8");
    } catch {
      return "";
    }
  };
  const done = () => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  };
  return { cfg, typed, done };
}
const pr = { n: 12, repo: "a/b", head: "abcdef1234567", worktree: "/wt/12", tickets: ["AB-1"], rec: null };
const recorder = { id: "block:rec", name: "recorder", state: "idle", screen: "", app: "claude" };
const orchestrator = { id: "block:orch", name: "Orchestrator", role: "orchestrator", app: "claude" };
const home = (setup: string) => ({
  recorder: recorderConf({ recorder: { setup } }),
  recorders: [recorder],
  agent_blocks: [orchestrator],
  conf: starter,
  prs: [pr],
});

test("typed recorder outcomes preserve the PR key and act on the supplied block", async (t) => {
  const f = fixture();
  t.after(f.done);
  const requested = requestRecordingOutcome(f.cfg, home("orchestrator"), pr, { direct: true, by: "block:caller" });
  assert.deepEqual(requested, { status: "requested", pr: "a/b#12", recorder: "recorder", message: "sent to recorder: RECORD #12 /wt/12 AB-1" });
  updateState(f.cfg, st => { st.spawned[recorder.id] = { name: recorder.name }; });
  const params = { effort: f.cfg.name, pr: "12", kind: "recorded" as const, text: "https://proof" };
  assert.equal((await runFinishOperation(f.cfg, "recorder.answer", params)).status, "refused");
  assert.equal(loadState(f.cfg).requested["a/b#12"].answered, undefined);
  const answered = await runFinishOperation(f.cfg, "recorder.answer", { ...params, block: recorder.id });
  assert.deepEqual(answered, { status: "recorded", pr: "a/b#12", recorder: "recorder", message: "recorded a/b#12 by recorder" });
  assert.equal(loadState(f.cfg).requested["a/b#12"].detail, "https://proof");
  assert.deepEqual(loadState(f.cfg).holds, {});
  assert.equal(actions(f.cfg, null).find(action => action.action === "record")?.by, "block:caller");
});

test("record sends the request, notes it in state and the action log; the answer closes it", () => {
  const { cfg, typed, done } = fixture();
  try {
    const out = requestRecording(cfg, home("self"), findPr([pr], "#12"), { direct: true });
    assert.equal(out, "sent to recorder: RECORD #12 /wt/12 AB-1");
    assert.match(typed(), /send -b block:rec -- RECORD #12 \/wt\/12 AB-1/);
    const req = loadState(cfg).requested["a/b#12"];
    assert.equal(req.sha, pr.head);
    assert.equal(req.block, "block:rec");
    assert.deepEqual(loadState(cfg).holds, {}, "a recorder on its own server holds nothing");
    assert.equal(recorderCell(recorderConf({ recorder: { setup: "self" } }), pr, loadState(cfg), [recorder], [])[0], "asked 0m");

    recorderAnswer(cfg, "recorded", "12", "https://proof", recorder);
    const st = loadState(cfg);
    assert.equal(st.requested["a/b#12"].result, "recorded");
    assert.equal(recorderCell(recorderConf({ recorder: { setup: "self" } }), pr, st, [recorder], [])[0], "recorded 0m");
    const log = actions(cfg, null).map((a) => [a.action, a.pr, a.url ?? a.text]);
    assert.deepEqual(log, [
      ["record", "a/b#12", "RECORD #12 /wt/12 AB-1"],
      ["recorded", "a/b#12", "https://proof"],
    ]);
    assert.deepEqual(history(recorderConf({ recorder: { setup: "self" } })!, [recorder], () => "", [pr], recorderLog(cfg)), [
      ["12", "AB-1", "recorded", "recorder", "https://proof"],
    ]);
  } finally {
    done();
  }
});

test("on a shared dev server, record holds the recorder until it answers and refuses a second PR meanwhile", () => {
  const { cfg, done } = fixture();
  try {
    const d = home("orchestrator");
    requestRecording(cfg, d, pr, { recorder: "recorder", direct: true });
    assert.deepEqual(loadState(cfg).holds, { "block:rec": ["proof:a/b#12"] });
    const other = { ...pr, n: 13 };
    assert.throws(() => requestRecording(cfg, d, other, { direct: true }), /holds proof:a\/b#12/);
    recorderAnswer(cfg, "record_blocked", "#12", "no proof skill", recorder);
    assert.deepEqual(loadState(cfg).holds, {});
    assert.equal(loadState(cfg).requested["a/b#12"].result, "blocked");
    assert.equal(recorderCell(d.recorder, pr, loadState(cfg), [recorder], [])[0], "BLOCKED");
    requestRecording(cfg, d, other, { direct: true });
    assert.deepEqual(loadState(cfg).holds, { "block:rec": ["proof:a/b#13"] });
  } finally {
    done();
  }
});

test("a recorder that printed its marker instead of answering is not held for good", () => {
  const { cfg, done } = fixture();
  try {
    const d = home("orchestrator");
    requestRecording(cfg, d, pr, { direct: true });
    const other = { ...pr, n: 13 };
    // It answered on screen (rex-effort recorded failed): the hold on #12 drops and #13 goes through.
    d.recorders = [{ ...recorder, screen: "> RECORD #12 /wt/12 AB-1\nRECORDED #12 https://proof\n> " }];
    requestRecording(cfg, d, other, { direct: true });
    assert.deepEqual(loadState(cfg).holds, { "block:rec": ["proof:a/b#13"] });
    // A marker for #13 left over from before the latest #13 request does not answer it.
    d.recorders = [{ ...recorder, screen: "RECORDED #13 https://old\n> RECORD #13 /wt/12 AB-1\n> " }];
    assert.throws(() => requestRecording(cfg, d, pr, { recorder: "recorder", direct: true }), /holds proof:a\/b#13/);
    // With no recorder named, a free recorder is picked over the one still held.
    d.recorders = [...d.recorders, { ...recorder, id: "block:rec2", name: "recorder-2" }];
    assert.match(requestRecording(cfg, d, pr, { direct: true }), /^sent to recorder-2:/);
  } finally {
    done();
  }
});

test("the Board on a shared dev server asks the orchestrator with texts.record_via_orchestrator", () => {
  const { cfg, typed, done } = fixture();
  try {
    assert.equal(requestRecording(cfg, home("orchestrator"), pr, { direct: false }), "Recording requested through Orchestrator");
    assert.match(typed(), /send -b block:orch -- Please get proof for a\/b#12: .*rex-effort record a\/b#12 --recorder recorder/);
    assert.deepEqual(loadState(cfg).requested, {}, "nothing is requested until the orchestrator runs record");
    const custom = viaOrchestrator(pr, recorder, { record_via_orchestrator: "proof {pr} on {recorder} at {head}" });
    assert.equal(custom, "proof a/b#12 on recorder at abcdef1234");
  } finally {
    done();
  }
});

test("record refuses a busy or unknown recorder, and a PR it cannot place", () => {
  const { cfg, done } = fixture();
  try {
    const busy = { ...home("self"), recorders: [{ ...recorder, state: "working" }] };
    assert.throws(() => requestRecording(cfg, busy, pr, { direct: true }), /no idle recorder/);
    assert.throws(() => requestRecording(cfg, busy, pr, { recorder: "recorder", direct: true }), /busy/);
    assert.throws(() => requestRecording(cfg, home("self"), pr, { recorder: "rec-9", direct: true }), /no recorder rec-9/);
    assert.throws(() => requestRecording(cfg, home("self"), { ...pr, worktree: null }, { direct: true }), /no local worktree/);
    assert.throws(() => findPr([pr, { ...pr, repo: "c/d" }], "12"), /name the repo/);
    assert.equal(findPr([pr, { ...pr, repo: "c/d" }], "c/d#12").repo, "c/d");
    assert.throws(() => findPr([pr], "99"), /no PR 99/);
  } finally {
    done();
  }
});

test("recording history reads a Claude recorder's screen, not only Codex's prompt mark", () => {
  const rc = recorderConf({ recorder: { setup: "self" } })!;
  const claude =
    "> RECORD #11 /wt AB-4\n⏺ Recording…\nRECORDED #11 https://rec\n\n> RECORD #12 /wt AB-5\nRECORDER BLOCKED #12 no server\n> \n";
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => claude, []), [
    ["12", "AB-5", "blocked", "Rec", "RECORDER BLOCKED #12 no server"],
    ["11", "AB-4", "recorded", "Rec", "https://rec"],
  ]);
  const newer = "❯ RECORD #11 /wt AB-4\nworking\n❯ \n";
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => newer, []), [["11", "AB-4", "in progress", "Rec", ""]]);
});

test("an answer in the action log wins over the same request on screen; an unrequested answer still shows", () => {
  const rc = recorderConf({ recorder: { setup: "self" } })!;
  const log = [
    { action: "record", pr: "a/b#11", block: "b", name: "Rec" },
    { action: "recorded", pr: "a/b#11", block: "b", name: "Rec", url: "https://log" },
    { action: "record_blocked", pr: "a/b#14", block: "b", name: "Rec", text: "no proof skill" },
  ];
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => "› RECORD #11 /wt AB-4\n", [], log), [
    ["14", "", "blocked", "Rec", "no proof skill"],
    ["11", "", "recorded", "Rec", "https://log"],
  ]);
});

test("a logged request answered only by a printed marker shows the marker's result, not in progress", () => {
  const rc = recorderConf({ recorder: { setup: "self" } })!;
  const log = [{ action: "record", pr: "a/b#11", block: "b", name: "Rec" }];
  const blocked = "❯ RECORD #11 /wt AB-4\nrex-effort: command not found\nRECORDER BLOCKED #11 no server\n❯ \n";
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => blocked, [], log), [
    ["11", "", "blocked", "Rec", "RECORDER BLOCKED #11 no server"],
  ]);
  const recorded = "› RECORD #11 /wt AB-4\nRECORDED #11 https://rec\n";
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => recorded, [], log), [
    ["11", "", "recorded", "Rec", "https://rec"],
  ]);
  // A retake typed after an earlier printed result: the newest request on screen decides.
  const retake = "› RECORD #11 /wt AB-4\nRECORDED #11 https://old\n› RECORD #11 /wt AB-4\nworking\n";
  assert.deepEqual(history(rc, [{ id: "b", name: "Rec" }], () => retake, [], log), [["11", "", "in progress", "Rec", ""]]);
});

test("a bare number pending in two repos is refused, not answered to neither", () => {
  const { cfg, done } = fixture();
  try {
    const web = { ...pr, repo: "a/web" },
      api = { ...pr, repo: "a/api" };
    const d = { ...home("self"), prs: [web, api] };
    requestRecording(cfg, d, web, { direct: true });
    requestRecording(cfg, d, api, { direct: true });
    const before = JSON.stringify(loadState(cfg));
    assert.throws(
      () => recorderAnswer(cfg, "recorded", "12", "https://proof", recorder),
      /#12 is in a\/web#12 and a\/api#12: name the repo \(owner\/repo#N\)/,
    );
    assert.equal(JSON.stringify(loadState(cfg)), before, "nothing is marked answered");
    assert.match(recorderAnswer(cfg, "recorded", "a/api#12", "https://proof", recorder), /recorded a\/api#12/);
    assert.equal(loadState(cfg).requested["a/api#12"].result, "recorded");
  } finally {
    done();
  }
});

test("a bare number answers the one request still pending, not one already answered in another repo", () => {
  const { cfg, done } = fixture();
  try {
    const web = { ...pr, repo: "a/web" },
      api = { ...pr, repo: "a/api" };
    const d = { ...home("self"), prs: [web, api] };
    requestRecording(cfg, d, web, { direct: true });
    recorderAnswer(cfg, "recorded", "a/web#12", "https://web", recorder);
    requestRecording(cfg, d, api, { direct: true });
    assert.match(recorderAnswer(cfg, "record_blocked", "12", "no server", recorder), /for a\/api#12/);
    const st = loadState(cfg);
    assert.equal(st.requested["a/api#12"].result, "blocked");
    assert.equal(st.requested["a/web#12"].detail, "https://web", "the earlier answer is untouched");
  } finally {
    done();
  }
});


test("a lost Rex reply leaves a durable intent and cannot send the same recording twice", async t => {
  const f = fixture();
  t.after(f.done);
  const rex = join(f.cfg.state, "..", "rex");
  const original = readFileSync(rex, "utf8");
  writeFileSync(rex, original + 'if [ "$1" = send-key ]; then exit 1; fi\n');
  const params = { effort: f.cfg.name, pr: "12", block: "block:caller", requestId: "record-12" };
  const request = (input: typeof params) => runRecorderMutation(f.cfg, "recorder.request", input, () =>
    requestRecordingOutcome(f.cfg, home("self"), pr, { direct: true, requestId: input.requestId }));
  assert.equal((await request(params)).status, "uncertain");
  assert.equal(loadState(f.cfg).requested["a/b#12"].dispatch, "pending");
  assert.equal((await request(params)).status, "uncertain");
  assert.equal((await request({ ...params, requestId: "new-id" })).status, "uncertain");
  assert.equal(f.typed().match(/^send -b/gm)?.length, 1);
  assert.equal(lookupRecorderReceipt(f.cfg, { ...params, operation: "recorder.request", block: "block:other" }), null);
  assert.equal(lookupRecorderReceipt(f.cfg, { ...params, operation: "recorder.request" })?.result.status, "uncertain");
  recorderAnswer(f.cfg, "recorded", "12", "https://proof", recorder);
  assert.equal(lookupRecorderReceipt(f.cfg, { ...params, operation: "recorder.request" })?.result.status, "requested");
  assert.equal(f.typed().match(/^send -b/gm)?.length, 1);
});

test("recorded and blocked answers each commit one durable result", async t => {
  const f = fixture();
  t.after(f.done);
  updateState(f.cfg, st => { st.spawned[recorder.id] = { name: recorder.name }; });
  for (const [kind, status] of [["recorded", "recorded"], ["record_blocked", "blocked"]] as const) {
    const params = { effort: f.cfg.name, block: recorder.id, pr: "a/b#12", kind, text: "details", requestId: "answer-" + kind };
    const result = await runFinishOperation(f.cfg, "recorder.answer", params);
    assert.equal(result.status, status);
    assert.deepEqual(await runFinishOperation(f.cfg, "recorder.answer", params), result);
    assert.deepEqual(await runFinishOperation(f.cfg, "recorder.lookup", {
      effort: f.cfg.name, block: recorder.id, operation: "recorder.answer", requestId: params.requestId,
    }), { operation: "recorder.answer", requestId: params.requestId, result });
    await assert.rejects(runFinishOperation(f.cfg, "recorder.answer", { ...params, text: "changed" }), /identifies different input/);
    assert.equal(actions(f.cfg, null).filter(action => action.action === kind).length, 1);
  }
});
