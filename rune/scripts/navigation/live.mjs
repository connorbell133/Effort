// Native Mac check of keyboard navigation (EFT-365): Back to a row's focus and the sidebar's scroll,
// the panel's tabs from the keyboard, and the block named at 200 % zoom. The fixture window has no
// engine, so nothing is read or sent. It stays in the background (--inspect-background) and every
// input goes through Rune's inspector, never the OS, the pointer or the clipboard.
//
//   node scripts/navigation/live.mjs [OUT_DIR]     (after `cargo build --locked` from rune/)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), "eft365-"));
mkdirSync(out, { recursive: true });
const binary = process.env.NAVIGATION_RUNE ?? fileURLToPath(new URL("../../target/debug/effort-rune", import.meta.url));
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const log = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));

// 330 points high, so the sidebar scrolls to reach studio's worker.
const app = spawn(binary, ["--inspect-socket", "stdin", "--inspect-background", "--scene", "observed",
  "--size", "1280x330", "--theme", "dark"], {
  env: { ...process.env, EFFORT_RUNE_ENGINE: "fixture", EFFORT_RUNE_STATE: join(out, "state") },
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
const key = (name, cmd = false) => input({ type: "key", name, cmd });
const focus = key => input({ focus_key: key });
const snap = name => rpc("snap", { path: join(out, `rune-${name}.png`) });
const node = (s, key) => s.nodes.find(n => n.key === key);
const rect = (s, key) => s.tree.elements.find(e => e.key === key)?.rect;
const focused = s => s.nodes.find(n => n.states?.includes("focused"))?.key;
const selected = s => s.nodes.filter(n => n.role === "list-box-option" && n.states?.includes("selected")).map(n => n.key);
const settle = () => new Promise(r => setTimeout(r, 300));

const local = "worker:local:atlas:a";
const studio = "worker:studio:atlas:b";
try {
  await rpc("hello");
  let s = await tree();
  for (const k of ["history-back", "history-forward"]) {
    const n = node(s, k);
    assert.ok(n?.role === "button" && n.description && n.states?.includes("disabled"), `${k} ${JSON.stringify(n)}`);
  }

  // Open a row by keyboard, then studio's (the sidebar scrolls to it), then leave and go Back.
  await focus(local);
  await key("Enter");
  await focus(studio);
  await settle();
  s = await tree();
  // Where the row sits on screen shows the sidebar's scroll: the same place after Back.
  const left = rect(s, studio);
  await key("Enter");
  s = await tree();
  assert.deepEqual(selected(s), [studio]);
  await focus("session:local:atlas");
  await snap("1-before-back");
  await key("[", true);
  await settle();
  s = await tree();
  assert.deepEqual(selected(s), [local], "Back reopens the previous worker");
  assert.equal(focused(s), studio, "focus returns to the row it was left by");
  assert.deepEqual(rect(s, studio), left, "the sidebar is scrolled where it was");
  log("back", { selected: selected(s), focused: focused(s), row: left, back: node(s, "history-back").states,
    forward: node(s, "history-forward").states });
  await snap("2-after-back");
  await key("]", true);
  s = await tree();
  assert.deepEqual(selected(s), [studio], "Forward");

  // The panel's tabs: arrows move focus without opening, Return and Space open.
  await focus("inspector-tab:session");
  await key("Right");
  s = await tree();
  assert.equal(focused(s), "inspector-tab:inbox");
  assert.ok(node(s, "inspector-session"), "Right only moves focus");
  await key("Enter");
  s = await tree();
  assert.ok(node(s, "inspector-inbox")?.role === "tab-panel");
  await key("End");
  await input({ type: "type", text: " " }); // Space reaches a control as typed text
  s = await tree();
  assert.ok(node(s, "inspector-bursts"));
  log("tabs", { focused: focused(s), tab: node(s, "inspector-tab:bursts") });
  await snap("3-tabs");

  // 200 %: ⌘= four times (1.2² = 1.44) then more; the panel leaves the dock, the block stays named.
  for (let i = 0; i < 4; i++) await key("=", true);
  await settle();
  s = await tree();
  const title = rect(s, "conversation-title");
  const rex = rect(s, "open-in-rex:studio:atlas:b");
  assert.ok(!node(s, "inspector:studio:atlas:b"), "the panel is a sheet, closed");
  assert.ok(title[2] >= 60 && title[0] + title[2] <= rex[0] - 12, `title ${title} before ${rex}`);
  await focus("composer:studio:atlas:b");
  await input({ type: "type", text: "still usable", every: 0.01 });
  s = await tree();
  assert.equal(node(s, "composer:studio:atlas:b")?.value, "still usable");
  log("zoom", { title, composer: rect(s, "composer:studio:atlas:b"), scale: s.tree.scale ?? null });
  await snap("4-zoomed");
  writeFileSync(join(out, "rune-4-zoomed-tree.json"), JSON.stringify(s.tree, null, 2));
  await key("0", true);
  log("done", { out });
} finally {
  await rpc("quit").catch(() => app.kill());
  await new Promise(r => setTimeout(r, 500));
  if (app.exitCode === null) app.kill();
  lines.close();
}
