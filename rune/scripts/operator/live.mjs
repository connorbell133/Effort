// Live operator proof in Rune: one disposable worker asks, the operator answers from the composer,
// the relay loses that send's acknowledgement after the owner has answered it, and a second answer
// goes through. Source the stage's env.sh first. The window stays in the background
// (--inspect-background) and all input goes through Rune's inspector, never the OS or the clipboard.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { OPERATOR_STAGE: stage, OPERATOR_SESSION: session, OPERATOR_BLOCK: block } = process.env;
assert.match(stage ?? "", /^\/tmp\/eft361\.[^/]+$/);
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const binary = process.env.OPERATOR_RUNE ?? fileURLToPath(new URL("../../target/debug/effort-rune", import.meta.url));
const record = process.env.OPERATOR_RECORD === "1";
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
};
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const capture = () => execFileSync("rex", ["--autostart=false", "block", "capture", "-s", session, "-b", block, "--trim"], { encoding: "utf8", timeout: 3000 });
const proxy = () => existsSync(join(out, "relay-proxy.jsonl"))
  ? readFileSync(join(out, "relay-proxy.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
const dispatched = () => proxy().filter(e => e.event === "request").length;

const app = spawn(binary, ["--inspect-socket", "stdin", "--inspect-background", "--size", "1280x800", "--theme", "dark"], {
  env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"),
    REX_EFFORT_ENGINE_EXECUTABLE: join(stage, "engine-rune") },
  stdio: ["pipe", "pipe", "inherit"],
});
const lines = createInterface({ input: app.stdout });
const pending = new Map();
let next = 0;
lines.on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
const rpc = (method, params = {}) => new Promise((done, fail) => {
  const id = ++next;
  const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 8000);
  pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
  app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const tree = async () => { const s = await rpc("tree"); return { ...s, nodes: flatten(s.tree.accessibility) }; };
const input = event => rpc("input", { event, awaitFrame: true });
const snap = name => rpc("snap", { path: join(out, `rune-${name}.png`) });
const save = (name, state) => writeFileSync(join(out, `rune-${name}-tree.json`), JSON.stringify(state.tree, null, 2));
const wait = async (what, accept, ms = 30000) => {
  const deadline = performance.now() + ms;
  let state;
  do {
    state = await tree();
    const found = accept(state);
    if (found) return { state, found };
    await delay(150);
  } while (performance.now() < deadline);
  save("timeout", state);
  throw Error(`Rune did not show ${what}`);
};
const byKey = (state, key) => state.nodes.find(n => n.key === key);
const press = async (key, action = "click") => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await tree();
    const node = byKey(state, key);
    assert.ok(node?.description && node.actions?.includes(action), `${key} ${action}`);
    try { return await rpc("action", { revision: state.revision, key, action, awaitFrame: true }); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(50); }
  }
  throw Error(`${key} stayed stale`);
};
const status = state => /Status: ([^.]+)\./.exec(state.nodes.find(n => n.key === k("worker"))?.description ?? "")?.[1];
let suffix;
const k = purpose => `${purpose}:${suffix}`;

try {
  await rpc("hello");
  if (record) await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 120 });
  // Running: the worker has started and not asked yet.
  const { state: first, found: row } = await wait("Worker A in the sidebar", s =>
    s.nodes.find(n => n.key?.startsWith("worker:") && n.key.endsWith(`:${encodeURIComponent(block)}`)));
  suffix = row.key.slice("worker:".length);
  const empty = first.tree.elements.find(e => e.key === "conversation-empty");
  assert.ok(empty, "the empty state shows before a selection");
  log("running", { row: row.key, description: row.description });
  await snap("0-empty");
  save("0-empty", first);
  // Selecting the worker must clear the empty state from the painted frame, not only the tree.
  await press(row.key);
  await snap("1-selected-frame-0");
  await snap("1-selected-frame-1");
  await delay(120);
  await snap("1-selected-frame-2");
  const selected = await tree();
  assert.ok(!selected.tree.elements.some(e => e.key === "conversation-empty"));
  writeFileSync(join(out, "empty-state-rect.json"), JSON.stringify({ rect: empty.rect, scale: first.tree.scale ?? null }));
  log("selected", { status: status(selected) });
  // No transcript and nothing said: the worker's terminal shows, as the renderer's BlockScreen.
  const { state: screened, found: screen } = await wait("the worker's screen", s =>
    s.nodes.find(n => n.key === k("screen-text") && (n.name ?? "").includes("Worker ready.")));
  log("screen", { key: screen.key, panel: byKey(screened, k("screen"))?.name,
    status: byKey(screened, "conversation-status")?.name });
  save("1-running", screened);

  // Question: the worker asks through the owner; sidebar, Bursts and Inbox agree.
  const { state: asked } = await wait("Needs you", s => status(s) === "Needs you");
  log("question", { status: status(asked) });
  await press("inspector-tab:inbox").catch(async () => { await press("right-panel-toggle"); await press("inspector-tab:inbox"); });
  const { state: inbox, found: item } = await wait("the question in the Inbox", s =>
    s.nodes.find(n => n.key?.startsWith("inbox-item:")));
  log("inbox", { item: item.key, name: item.name, description: item.description });
  await snap("2-question");
  save("2-question", inbox);

  // Answer: Enter in the composer sends it. The proxy loses the acknowledgement and ends the relay.
  await rpc("input", { event: { focus_key: k("composer") }, awaitFrame: true });
  const answer = "Base it on main.";
  await input({ type: "type", text: answer, every: 0.01 });
  await input({ type: "key", name: "Enter" });
  const { state: lost, found: notice } = await wait("Delivery not confirmed", s =>
    s.nodes.find(n => n.key?.startsWith(`delivery:${suffix}:`) && /not confirmed/i.test(n.name ?? "")));
  assert.equal(dispatched(), 1, "one block.send dispatched");
  assert.ok(proxy().some(e => e.event === "dropped-reply-and-closed-relay"));
  const draft = byKey(lost, k("composer"));
  assert.ok(draft?.states?.includes("focused"), "the composer keeps focus through the loss");
  log("ack-lost", { notice: notice.name, description: notice.description, dispatched: dispatched(), draft: draft?.value ?? "" });
  await snap("3-ack-lost");
  save("3-ack-lost", lost);
  await wait("the worker's echo", () => capture().includes(`ANSWER 1: ${answer}`), 15000);
  const { state: answered } = await wait("the question resolved", s => status(s) !== "Needs you");
  log("answered", { status: status(answered), worker: "ANSWER 1 echoed", stillUncertain: !!byKey(answered, notice.key) });
  await snap("4-answered");
  save("4-answered", answered);

  // The same text again is refused while the first send is uncertain; nothing is dispatched.
  await rpc("input", { event: { focus_key: k("composer") }, awaitFrame: true });
  await input({ type: "type", text: answer, every: 0.01 });
  await input({ type: "key", name: "Enter" });
  const { found: refusal } = await wait("the repeat refused", s => byKey(s, k("send-error")));
  await delay(1000);
  assert.equal(dispatched(), 1, "the repeat was not dispatched");
  log("repeat-refused", { message: refusal.name, dispatched: dispatched() });
  await snap("5-repeat-refused");
  // Dismiss settles the notice locally and sends nothing.
  const dismiss = notice.key.replace(/^delivery:/, "delivery-dismiss:");
  await press(dismiss);
  await wait("the notice dismissed", s => !byKey(s, notice.key));
  await delay(1000);
  assert.equal(dispatched(), 1, "Dismiss sent nothing");
  log("dismissed", { dispatched: dispatched() });

  // The next question, answered on the reconnected relay, is delivered once.
  await wait("the second question", s => status(s) === "Needs you", 40000);
  // This one goes by the Send button (the first went by Enter): enabled once there is text.
  const second = "Then open the PR.";
  await rpc("input", { event: { focus_key: k("composer") }, awaitFrame: true });
  await input({ type: "key", name: "a", cmd: true });
  await input({ type: "type", text: second, every: 0.01 });
  const { state: ready, found: send } = await wait("Send enabled", s => {
    const n = byKey(s, k("send"));
    return n && !n.states?.includes("disabled") && n.actions?.includes("click") ? n : null;
  });
  log("send-enabled", { key: send.key, name: send.name, description: send.description, states: send.states });
  save("5b-send-enabled", ready);
  await press(k("send"));
  await wait("the second echo", () => capture().includes(`ANSWER 2: ${second}`), 20000);
  // The worker's own Done settles it: its report in the Inbox and no question left. The row may
  // still read Working: like the renderer's `sentPending`, a send shows Working for up to a
  // minute unless Rex reports something newer, and a shell's `done` changes no Rex state.
  const { state: done } = await wait("the worker's Done report", s =>
    s.nodes.some(n => n.key?.startsWith("inbox-item:") && /^Completion report/.test(n.description ?? ""))
    && !s.nodes.some(n => n.key?.startsWith("inbox-item:") && /^Question/.test(n.description ?? "")), 30000);
  assert.equal(dispatched(), 2, "exactly two dispatches in all");
  const { state: shown } = await wait("the capture with the answer and no stale bubble", s =>
    (byKey(s, k("screen-text"))?.name ?? "").includes(`ANSWER 2: ${second}`)
    && !s.nodes.some(n => n.key?.startsWith(`pending:${suffix}:`) || n.key?.startsWith(`delivery:${suffix}:`)), 10000);
  log("delivered", { row: status(done), dispatched: dispatched(),
    reports: shown.nodes.filter(n => n.key?.startsWith("inbox-item:")).map(n => n.name) });
  await snap("6-delivered");
  save("6-delivered", shown);
  writeFileSync(join(out, "worker-capture.txt"), capture());
} finally {
  if (record) await rpc("record.stop").catch(e => log("record-stop-error", { message: e.message }));
  await rpc("quit").catch(() => app.kill());
  await delay(800);
  if (app.exitCode === null) app.kill();
  lines.close();
}
