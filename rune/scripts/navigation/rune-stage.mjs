// Rune's half of the paired navigation proof (EFT-365), against the stage stage.sh made: a refused
// link, a host-qualified link, keyboard Back, the panel's tabs, folders and 200 % zoom. Each window
// stays in the background (--inspect-background); input goes through Rune's inspector only, never
// the OS, the pointer or the clipboard. Source the stage's env.sh, then:
//
//   NAVIGATION_RUNE=/abs/effort-rune [NAVIGATION_AX=/abs/ax-controls] node scripts/navigation/rune-stage.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const { NAVIGATION_STAGE: stage, NAVIGATION_EFFORT: effort, NAVIGATION_BLOCKS: blockList,
  NAVIGATION_RUNE: binary, NAVIGATION_AX: ax } = process.env;
assert.match(stage ?? "", /^\/tmp\/eft365\.[^/]+$/);
assert.ok(binary?.startsWith("/"), "NAVIGATION_RUNE: the debug binary built from this tree");
const blocks = blockList.split(" ");
const out = join(stage, "raw", "rune");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "rune.jsonl"), line + "\n", { flag: "a" });
};
log("binary", { sha256: createHash("sha256").update(readFileSync(binary)).digest("hex") });
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const worker = id => `worker:local:${effort}:${id}`;
const [a, h] = [worker(blocks[0]), worker(blocks.at(-1))];
const sessionRow = `session:local:${effort}`;

/** One disposable window, opened on `link`, closed by `run`'s end. */
async function window(name, link, run) {
  const app = spawn(binary, ["--inspect-socket", "stdin", "--inspect-background", "--size", "1600x1000", "--theme", "dark"], {
    env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, `rune-state-${name}`),
      EFFORT_RUNE_LINK: link },
    stdio: ["pipe", "pipe", "inherit"],
  });
  log("launch", { window: name, pid: app.pid, link });
  const lines = createInterface({ input: app.stdout });
  const pending = new Map();
  let next = 0;
  lines.on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
    app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const w = {
    rpc,
    tree: async () => { const s = await rpc("tree"); return { ...s, nodes: flatten(s.tree.accessibility) }; },
    input: event => rpc("input", { event, awaitFrame: true }),
    key: (key, cmd = false) => w.input({ type: "key", name: key, cmd }),
    focus: key => w.input({ focus_key: key }),
    async still(label) {
      await rpc("snap", { path: join(out, `rune-${name}-${label}.png`) });
      const s = await w.tree();
      writeFileSync(join(out, `rune-${name}-${label}-tree.json`), JSON.stringify(s.tree, null, 1));
      return s;
    },
    async wait(what, accept, ms = 30000) {
      const deadline = performance.now() + ms;
      let s;
      do { s = await w.tree(); if (accept(s)) return s; await delay(150); } while (performance.now() < deadline);
      writeFileSync(join(out, `rune-${name}-timeout-tree.json`), JSON.stringify(s.tree, null, 1));
      throw Error(`Rune (${name}) did not show ${what}`);
    },
    /** The lead's read-only AX helper, on this window's own PID, while the state is on screen. */
    ax(label, ids) {
      if (!ax) return log("ax-skipped", { label });
      let code = 0, json = "";
      try { json = execFileSync(ax, [String(app.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
      catch (e) { code = e.status ?? -1; json = e.stdout ?? ""; }
      writeFileSync(join(out, `ax-${name}-${label}.json`), json);
      log("ax", { label, code, ...(json ? (({ missing, duplicate, visited }) => ({ missing, duplicate, visited }))(JSON.parse(json)) : {}) });
      return json ? JSON.parse(json) : null;
    },
  };
  try {
    await rpc("hello");
    await rpc("record.start", { path: join(out, `rune-${name}.mp4`), fps: 24, maxDuration: 180 });
    // The stage's session must be on screen before anything is recorded as proof.
    await w.wait("the staged session", s => node(s, sessionRow));
    await run(w);
  } finally {
    await rpc("record.stop").catch(e => log("record-stop-error", { message: e.message }));
    await rpc("quit").catch(() => app.kill());
    await delay(500);
    if (app.exitCode === null) app.kill();
    lines.close();
    log("closed", { window: name, pid: app.pid });
  }
}
const node = (s, key) => s.nodes.find(n => n.key === key);
const rect = (s, key) => s.tree.elements.find(e => e.key === key)?.rect;
const focused = s => s.nodes.find(n => n.states?.includes("focused"))?.key;
const selected = s => s.nodes.filter(n => n.role === "list-box-option" && n.states?.includes("selected")).map(n => n.key);

/** Every control in a live tree has a key, a name and a role, and no key is used twice. */
function audit(label, s) {
  const controls = s.nodes.filter(n => n.actions?.some(x => ["click", "focus", "expand", "collapse"].includes(x)));
  const keys = controls.map(n => n.key);
  const unnamed = controls.filter(n => !n.key || !n.name || !n.role).map(n => n.key ?? n.role);
  const twice = [...new Set(keys.filter((k, i) => k && keys.indexOf(k) !== i))];
  log("audit", { label, controls: controls.length, unnamed, twice });
  assert.deepEqual(unnamed, [], `${label}: controls without key, name or role`);
  assert.deepEqual(twice, [], `${label}: duplicate keys`);
}

// 1. A link to a host this Mac has no connection to, whose effort and block are This Mac's.
await window("refused", `/nowhere/${encodeURIComponent(effort)}/${encodeURIComponent(blocks[0])}`, async w => {
  const s = await w.wait("the refusal", s => node(s, "link-error"));
  assert.match(node(s, "link-error").name ?? "", /no connection|not connected|nowhere/i);
  assert.deepEqual(selected(s), [], "a refused link selects nothing");
  assert.ok(!node(s, a), "and reveals no folder");
  await delay(1500); // a late read would select or reveal something by now
  const later = await w.still("1-refused");
  assert.deepEqual(selected(later), []);
  log("refused", { error: node(later, "link-error").name, selected: selected(later) });
  audit("refused", later);
  w.ax("refused", ["history-back", "history-forward", sessionRow, `collapse:local:${effort}`, "link-error"]);
});

// 2. The same effort and block on the host the link names.
await window("main", `/local/${encodeURIComponent(effort)}/${encodeURIComponent(blocks[0])}`, async w => {
  let s = await w.wait("Worker A open", s => selected(s).includes(a) && node(s, "conversation-title"));
  assert.ok(!node(s, "inspector-tab:session"), "no Session tab where nothing reads sessions");
  s = await w.still("2-link");
  log("link", { selected: selected(s), title: node(s, "conversation-title")?.name });
  audit("link", s);
  w.ax("link", ["history-back", "history-forward", sessionRow, a, "conversation-title", "inspector-tab:inbox", "right-panel-toggle"]);

  // 3. Keyboard: from A's row down to H's, open it, then Back.
  await w.focus(a);
  for (let i = 0; i < 12 && focused(s = await w.tree()) !== h; i++) await w.key("Down");
  assert.equal(focused(s), h);
  const row = rect(s, h);
  await w.key("Enter");
  s = await w.wait("Worker H open", s => selected(s).includes(h));
  await w.still("3-opened");
  await w.key("[", true);
  s = await w.wait("Back to Worker A", s => selected(s).includes(a));
  await delay(300);
  s = await w.still("4-back");
  assert.equal(focused(s), h, "focus is on the row the keyboard opened from");
  assert.deepEqual(rect(s, h), row, "the sidebar is scrolled where it was");
  log("back", { selected: selected(s), focused: focused(s), row, forward: node(s, "history-forward").states });
  audit("back", s);
  w.ax("back", ["history-back", "history-forward", h, a]);
  await w.key("]", true);
  await w.wait("Forward to Worker H", s => selected(s).includes(h));
  await w.key("[", true);
  await w.wait("Back again", s => selected(s).includes(a));

  // 4. The panel's tabs from the keyboard: arrows move focus, Return and Space open.
  await w.focus("inspector-tab:inbox");
  await w.key("Right");
  s = await w.tree();
  assert.equal(focused(s), "inspector-tab:work");
  assert.ok(node(s, "inspector-inbox"), "Right only moves focus");
  await w.key("Enter");
  s = await w.tree();
  assert.ok(node(s, "inspector-work"));
  await w.key("End");
  await w.input({ type: "type", text: " " });
  s = await w.still("5-tabs");
  assert.ok(node(s, "inspector-bursts"));
  log("tabs", { focused: focused(s), tab: node(s, "inspector-tab:bursts")?.states });
  audit("tabs", s);
  w.ax("tabs", ["inspector-tab:inbox", "inspector-tab:work", "inspector-tab:blocks", "inspector-tab:bursts"]);

  // 5. The folder from its row: Left closes, Right opens.
  await w.focus(sessionRow);
  await w.key("Left");
  s = await w.still("6-folded");
  assert.ok(!node(s, a) && !node(s, `collapse:local:${effort}`).states?.includes("expanded"));
  w.ax("folded", [sessionRow, `collapse:local:${effort}`]);
  await w.key("Right");
  s = await w.wait("the folder open again", s => node(s, a));
  log("folder", { expanded: node(s, `collapse:local:${effort}`).states });

  // 6. About 200 %: ⌘= eight times (1.2⁴ ≈ 2.07) in a 1600-point window, so 772 points wide.
  for (let i = 0; i < 8; i++) await w.key("=", true);
  await delay(400);
  s = await w.tree();
  const title = rect(s, "conversation-title");
  const rex = rect(s, `open-in-rex:local:${effort}:${blocks[0]}`);
  assert.ok(title && title[2] >= 60 && (!rex || title[0] + title[2] <= rex[0] - 12), `title ${title} before ${rex}`);
  const composer = `composer:local:${effort}:${blocks[0]}`;
  await w.focus(composer);
  await w.input({ type: "type", text: "still usable", every: 0.01 });
  s = await w.still("7-zoomed");
  assert.equal(node(s, composer)?.value, "still usable");
  log("zoom", { title, titleName: node(s, "conversation-title")?.name, composer: rect(s, composer) });
  audit("zoomed", s);
  w.ax("zoomed", ["conversation-title", composer, "history-back"]);
  // Leave nothing typed behind.
  for (let i = 0; i < "still usable".length; i++) await w.key("Backspace");
  await w.key("0", true);
});
log("done", { out });
