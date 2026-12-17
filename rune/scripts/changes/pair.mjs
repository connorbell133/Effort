// The paired Changes proof (EFT-363): the Electron renderer (its windowless desktop bridge, so the
// real diffActions adapter, in headless Chromium on a spare port) and native Rune step through the
// same staged workers together. Each step reads the files and lines both draw and asserts they are
// the same. Source the stage's env.sh, then:
//
//   CHANGES_APP=/abs/checkout-with-a-built-desktop [CHANGES_RUNE=/abs/effort-rune] \
//     [CHANGES_AX=/abs/ax-helper] node scripts/changes/pair.mjs PORT
//
// Without CHANGES_RUNE only the renderer runs, offscreen. With it a Rune window opens in front, so
// hold the shared Mac slot first. CHANGES_RECEIPT=PATH writes Rune's PID and the IDs on screen at
// each AX point and waits (up to CHANGES_RECEIPT_SECS) for PATH.done.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const { CHANGES_STAGE: stage, CHANGES_EFFORT: effort, CHANGES_BLOCKS: blockList, CHANGES_OWNER: owner,
  CHANGES_APP: app, CHANGES_RUNE: binary, CHANGES_AX: ax, CHANGES_RECEIPT: receiptPath } = process.env;
assert.match(stage ?? "", /^\/private\/tmp\/eft363\.[^/]+$/);
assert.ok(app?.startsWith("/"), "CHANGES_APP: a checkout with a built desktop");
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
const [a, b, c, j, e, s, u] = blockList.split(" ");
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "pair.jsonl"), line + "\n", { flag: "a" });
};
const SIZE = { width: 1440, height: 900 };
const until = async (what, read, ms = 40000) => {
  const deadline = performance.now() + ms;
  for (;;) {
    const found = await read();
    if (found) return found;
    assert.ok(performance.now() < deadline, `never saw ${what}`);
    await delay(150);
  }
};

// The owner builds its first Board in the background; a client that asks earlier is told there is none.
let lastBoard = "no reply";
const boardReady = () => new Promise(done => {
  const sock = createConnection(join(process.env.REX_EFFORT_STATE, "serve.sock"));
  let buffer = "";
  const finish = ready => { sock.destroy(); done(ready); };
  sock.on("error", error => { lastBoard = error.message; finish(false); });
  sock.on("close", () => done(false));
  sock.setTimeout(3000, () => finish(false));
  sock.on("data", data => {
    buffer += data;
    const reply = buffer.split("\n").slice(0, -1).map(line => JSON.parse(line)).find(frame => frame.id === 1);
    if (!reply) return;
    lastBoard = JSON.stringify(reply).slice(0, 400);
    const ids = new Set(reply.result?.blocks?.map(block => block.id));
    finish(blockList.split(" ").every(id => ids.has(id)));
  });
  sock.write(JSON.stringify({ version: 1, id: 1, op: "board", params: { effort }, audience: "app" }) + "\n");
});

// ---- The renderer.
const require = createRequire(join(app, "apps/desktop/package.json"));
const env = { ...process.env, REX_EFFORT_WINDOWLESS_BRIDGE: "1", REX_EFFORT_HTTP_PORT: String(port),
  REX_EFFORT_USER_DATA: join(stage, "electron-profile") };
delete env.ELECTRON_RUN_AS_NODE;
const gateway = spawn(require("electron"), [join(app, "apps/desktop")], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
gateway.stdout.pipe(createWriteStream(join(out, "desktop.log")));
gateway.stderr.pipe(createWriteStream(join(out, "desktop.log"), { flags: "a" }));
const { chromium } = require("playwright-core");
let browser, context, page, rune;

const web = {
  select: async id => {
    await page.locator(`[data-sidebar-row="${id}"]`).first().click();
    await page.waitForURL(url => url.pathname.endsWith(encodeURIComponent(id)));
  },
  tab: () => page.getByRole("tab", { name: /^Changes/ }),
  press: name => page.getByRole("button", { name, exact: true }).first().click(),
  /** The files and, for the open ones, their lines, as `kind number text`. */
  read: () => page.evaluate(() => {
    const list = document.querySelector("[data-changes-list]");
    if (!list) return null;
    const kinds = { "change-addition": "+", "change-deletion": "-", context: " ", "context-expanded": " " };
    return {
      count: list.querySelector("[data-changes-count]")?.textContent ?? null,
      files: [...list.querySelectorAll("[data-patch-path]")].map(section => {
        const lines = [];
        const walk = root => {
          for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) walk(element.shadowRoot);
            const kind = kinds[element.getAttribute("data-line-type")];
            if (kind && element.hasAttribute("data-line")) lines.push(`${kind}${element.getAttribute("data-line")} ${element.textContent.replace(/\n$/, "")}`);
          }
        };
        walk(section);
        return { path: section.getAttribute("data-patch-path"), lines };
      }),
      text: list.innerText,
    };
  }),
};

// ---- Rune.
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const target = id => `local:${part(effort)}:${part(id)}`;
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune() {
  log("binary", { sha256: createHash("sha256").update(readFileSync(binary)).digest("hex") });
  const child = spawn(binary, ["--inspect-socket", "stdin", "--size", `${SIZE.width}x${SIZE.height}`, "--theme", "dark"], {
    env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"),
      EFFORT_RUNE_LINK: `/local/${encodeURIComponent(effort)}/${encodeURIComponent(a)}` },
    stdio: ["pipe", "pipe", "inherit"],
  });
  writeFileSync(join(out, "rune.pid"), String(child.pid));
  log("rune", { pid: child.pid, receipt: receiptPath ?? null });
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", line => {
    try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ }
  });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tree = async () => { const t = await rpc("tree"); return { ...t, nodes: flatten(t.tree.accessibility) }; };
  const node = (t, key) => t.nodes.find(n => n.key === key);
  const press = async key => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const t = await until(key, async () => { const t = await tree(); return node(t, key) && t; });
      assert.ok(node(t, key).description, `${key} has help`);
      try { return await rpc("action", { revision: t.revision, key, action: "click", awaitFrame: true }); }
      catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(50); }
    }
    throw Error(`${key} stayed stale`);
  };
  const read = async id => {
    const t = await tree();
    if (!node(t, `changes:${target(id)}`)) return null;
    const prefix = `changes-file:${target(id)}:`;
    return {
      count: node(t, `changes-count:${target(id)}`)?.name ?? null,
      files: t.nodes.filter(n => n.key?.startsWith(prefix)).map(n => ({
        path: n.name,
        lines: t.nodes.filter(l => l.key?.startsWith(`diff-line:${target(id)}:${part(n.name)}:`) && l.role === "list-item")
          .map(l => {
            const [, word, number, text] = /^(Added line|Removed line|Line) (\d*): ([\s\S]*)$/.exec(l.name);
            return `${{ "Added line": "+", "Removed line": "-", Line: " " }[word]}${number} ${text}`;
          }),
      })),
      text: t.nodes.map(n => n.name).filter(Boolean).join("\n"),
    };
  };
  await rpc("hello");
  if (process.env.CHANGES_RECORD !== "0") await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 170 });
  return { child, rpc, tree, node, press, read };
}

/** Controls of the tab on screen: key, role, name and help, none missing and no key twice. */
const audits = {};
async function audit(step, id) {
  const t = await rune.tree();
  const controls = t.nodes.filter(n => n.key?.endsWith(target(id)) || n.key?.includes(`${target(id)}:`) || n.key === "inspector-tab:changes")
    .filter(n => n.actions?.some(x => x === "click" || x === "focus"));
  const keys = t.nodes.map(n => n.key).filter(Boolean);
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  const bare = controls.filter(n => !n.name || !n.role || !n.description).map(n => n.key);
  audits[step] = controls.filter(n => !n.key.startsWith("diff-line:"))
    .map(({ key, role, name, description, states }) => ({ key, role, name, description, states: states ?? [] }));
  writeFileSync(join(out, "rune-controls.json"), JSON.stringify(audits, null, 1));
  assert.deepEqual(twice, [], `${step}: duplicate keys`);
  assert.deepEqual(bare, [], `${step}: controls without a name, role or help`);
}
/** The system tree's view of those IDs, while they are on screen. */
async function axPoint(step, ids) {
  if (receiptPath) {
    rmSync(`${receiptPath}.done`, { force: true });
    writeFileSync(receiptPath, JSON.stringify({ pid: rune.child.pid, step, ids, written: new Date().toISOString() }) + "\n");
    log("receipt", { path: receiptPath, pid: rune.child.pid, step, ids });
    const deadline = performance.now() + Number(process.env.CHANGES_RECEIPT_SECS ?? 0) * 1000;
    while (!existsSync(`${receiptPath}.done`) && performance.now() < deadline) await delay(500);
  }
  if (!ax) return;
  let code = 0, json = "";
  const run = () => {
    code = 0;
    try { json = execFileSync(ax, [String(rune.child.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
    catch (error) { code = error.status ?? -1; json = error.stdout ?? ""; }
  };
  run();
  if (code !== 0) { await delay(1500); run(); } // a window builds its system tree on the first request
  writeFileSync(join(out, `ax-${step}.json`), json);
  log("ax", { step, code, ids: ids.length });
}

const paths = state => state.files.map(f => f.path);
/** Waits for both clients to show these files, then, with `open`, the same lines in each. */
async function compare(step, id, files, { open = false, contains } = {}) {
  const ready = state => state && assertable(state) && (!contains || state.text.includes(contains));
  const assertable = state => JSON.stringify(paths(state)) === JSON.stringify(files)
    && (!open || state.files.every(f => f.lines.length));
  if (open && files.length) {
    const closed = await until(`${step}: the renderer's files`, async () => { const v = await web.read(); return v && JSON.stringify(paths(v)) === JSON.stringify(files) && v; });
    if (closed.files.some(f => !f.lines.length) && await page.getByRole("button", { name: "Expand all files" }).count()) await web.press("Expand all files");
    if (rune) {
      const v = await until(`${step}: Rune's files`, async () => { const v = await rune.read(id); return v && JSON.stringify(paths(v)) === JSON.stringify(files) && v; });
      if (v.files.some(f => !f.lines.length)) await rune.press(`changes-expand-all:${target(id)}`);
    }
  }
  const webState = await until(`${step}: the renderer`, async () => { const v = await web.read(); return ready(v) && v; });
  await delay(600);
  await page.screenshot({ path: join(out, `electron-${step}.png`) });
  const shown = await web.read();
  let native = null;
  if (rune) {
    let last = null;
    native = await until(`${step}: Rune`, async () => { last = await rune.read(id); return ready(last) && last; })
      .catch(error => { log("rune-read", { last }); throw error; });
    await rune.rpc("snap", { path: join(out, `rune-${step}.png`) });
    writeFileSync(join(out, `rune-${step}-tree.json`), JSON.stringify((await rune.tree()).tree, null, 1));
    await audit(step, id);
    assert.deepEqual(native.files, shown.files, `${step}: the same files and lines`);
    assert.equal(native.count, shown.count, `${step}: the same file count`);
  }
  log("step", { step, count: webState.count, files: shown.files, matched: rune ? "rune = renderer" : "renderer only" });
}

try {
  await until("the stage's Board", boardReady).catch(error => { log("board", { last: lastBoard }); throw error; });
  await until("the gateway", () => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false));
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: "dark",
    recordVideo: { dir: out, size: SIZE } });
  page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/local/${encodeURIComponent(effort)}/${encodeURIComponent(a)}`);
  if (binary) rune = await openRune();
  const select = async id => { await web.select(id); if (rune) await rune.press(`worker:${target(id)}`); };
  const tab = async () => { await web.tab().click(); if (rune) await rune.press("inspector-tab:changes"); };
  const press = async (webName, purpose, id) => { await web.press(webName); if (rune) await rune.press(`${purpose}:${target(id)}`); };

  const shared = ["notes.md", "old.txt", "total.js"];
  await page.locator(`[data-sidebar-row="${a}"]`).first().waitFor({ timeout: 30000 });
  await tab();
  await compare("1-live-git-a", a, shared, { open: true });
  if (rune) await axPoint("1-live-git", [`changes-expand-all:${target(a)}`, `changes-filter-toggle:${target(a)}`,
    `changes-layout-split:${target(a)}`, `changes-wrap:${target(a)}`, `changes-file:${target(a)}:total.js`]);
  await press("Split diff view", "changes-layout-split", a);
  await delay(800);
  await page.screenshot({ path: join(out, "electron-2-split.png") });
  if (rune) await rune.rpc("snap", { path: join(out, "rune-2-split.png") });
  await press("Unified diff view", "changes-layout-unified", a);
  // Attribution: B shares A's checkout, so it shows the same changes; C has its own worktree.
  await select(b);
  await tab();
  await compare("3-shared-b", b, shared, { open: true });
  await select(c);
  await tab();
  await compare("4-own-worktree-c", c, ["own.txt"], { open: true });
  await select(j);
  await tab();
  await compare("5-jj-live", j, ["live-only.txt", "recorded.txt"], { open: true });
  await press("Recorded @", "changes-source-recorded", j);
  await compare("6-jj-recorded", j, ["recorded.txt"], { open: true, contains: "@ against its parents" });
  if (rune) await axPoint("6-jj-recorded", [`changes-source-live:${target(j)}`, `changes-source-recorded:${target(j)}`]);
  await select(e);
  await tab();
  await compare("7-empty", e, [], { contains: "No changes." });
  // The race. S's Changes is open in both clients (the renderer offers a worker's tab only once its
  // diff has loaded), then a re-read that takes seconds starts, and A is selected before it answers.
  await select(s);
  await tab();
  await compare("8-slow-s", s, ["slow.txt"], { open: true });
  const delayed = join(stage, "slow.log");
  const lines = () => (existsSync(delayed) ? readFileSync(delayed, "utf8").trim().split("\n") : []);
  rmSync(delayed, { force: true });
  writeFileSync(join(stage, "slow.delay"), "1");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  if (rune) await rune.press("inspector-tab:changes");
  await until("S's read starting", () => lines().some(line => line.startsWith("start")));
  await select(a);
  writeFileSync(delayed, "switched-to-A\n", { flag: "a" });
  await tab();
  log("switched", { from: "S", to: "A" });
  let size = -1;
  await until("S's read finishing", async () => {
    const now = lines().length;
    const still = now === size;
    size = now;
    if (!still) await delay(2500);
    return still;
  }, 90000);
  writeFileSync(join(stage, "slow.delay"), "0");
  const order = lines(), at = order.indexOf("switched-to-A");
  writeFileSync(join(out, "delayed-read.log"), order.join("\n") + "\n");
  assert.ok(order.slice(0, at).some(line => line.startsWith("start")), "S's read started before A was selected");
  assert.ok(order.slice(at + 1).some(line => line.startsWith("end")), "and was still being read afterwards");
  await compare("9-after-delayed-s", a, shared, { open: true });
  // No checkout: neither client offers the tab.
  await select(u);
  await delay(4000);
  assert.equal(await web.tab().count(), 0, "the renderer offers U no Changes tab");
  if (rune) assert.ok(!(await rune.tree()).nodes.some(n => n.key === "inspector-tab:changes"), "Rune offers U no Changes tab");
  await page.screenshot({ path: join(out, "electron-10-outside-checkout.png") });
  if (rune) await rune.rpc("snap", { path: join(out, "rune-10-outside-checkout.png") });
  log("step", { step: "10-outside-checkout", changesTab: "not offered" });
  // The host goes away with a diff on screen: the stage's own owner, by its PID.
  await select(a);
  await tab();
  await compare("11-before-host-loss", a, shared, { open: true });
  process.kill(Number(owner), "SIGTERM");
  await delay(4000);
  await page.reload().catch(() => {});
  await delay(3000);
  await page.screenshot({ path: join(out, "electron-12-host-unavailable.png") });
  log("unavailable-renderer", { text: (await page.locator("main").first().innerText().catch(() => "")).slice(0, 400) });
  if (rune) {
    await until("Rune's unavailable host", async () => (await rune.tree()).nodes.some(n => n.key === "conversation-status" && n.name === "host-unavailable"));
    await rune.rpc("snap", { path: join(out, "rune-12-host-unavailable.png") });
    const left = (await rune.tree()).nodes.filter(n => /^(changes|diff-line)/.test(n.key ?? "")).map(n => n.key);
    assert.deepEqual(left, [], "no worker's diff, its own or a namesake's, is shown for a host that is away");
    log("unavailable-rune", { status: "host-unavailable" });
    await axPoint("11-unavailable", ["conversation-status"]);
  }
  log("done", { out });
} catch (error) {
  await page?.screenshot({ path: join(out, "electron-failure.png") }).catch(() => {});
  if (rune) {
    await rune.rpc("snap", { path: join(out, "rune-failure.png") }).catch(() => {});
    await rune.tree().then(t => writeFileSync(join(out, "rune-failure-tree.json"), JSON.stringify(t.tree))).catch(() => {});
  }
  throw error;
} finally {
  if (rune) {
    await rune.rpc("record.stop").catch(error => log("record-stop", { message: error.message }));
    await rune.rpc("quit").catch(() => rune.child.kill());
    await delay(500);
    if (rune.child.exitCode === null) rune.child.kill();
  }
  await context?.close();
  const video = readdirSync(out).find(f => f.endsWith(".webm") && f !== "electron.webm");
  if (video) renameSync(join(out, video), join(out, "electron.webm"));
  await browser?.close();
  try { process.kill(-gateway.pid, "SIGTERM"); } catch { /* already gone */ }
}
