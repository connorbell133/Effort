// The paired code-block proof (EFT-383): the Electron renderer (its windowless desktop bridge on a
// spare port, in headless Chromium) and native Rune open the same staged workers, whose synthetic
// transcripts hold fenced blocks (worker.py). Each step reads every block both draw (language, code,
// wrap state, frame and button geometry) and asserts they agree; then Wrap lines and Copy code are
// pressed in both. Source the stage's env.sh, then:
//
//   CODE_APP=/abs/checkout-with-a-built-desktop [CODE_RUNE=/abs/effort-rune] [CODE_AX=/abs/ax-helper] \
//     [CODE_FONT_SIZE=16] node scripts/code-block/pair.mjs PORT
//
// Without CODE_RUNE only the renderer runs, offscreen. With it a Rune window opens in front, so hold
// the shared Mac slot first. CODE_RECEIPT=PATH writes Rune's PID and the IDs on screen at each AX
// point and waits (up to CODE_RECEIPT_SECS) for PATH.done. CODE_FONT_SIZE saves that monospace size
// in both clients first (the renderer's `rex-effort:client-settings`) and checks it reaches code only.
// The general pasteboard is saved before anything is copied and put back after (terminal/pasteboard.js);
// only the stage's synthetic code is ever copied, and nothing a block shows is run.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { CODE_STAGE: stage, CODE_EFFORT: effort, CODE_BLOCKS: blockList, CODE_APP: app, CODE_RUNE: binary,
  CODE_AX: ax, CODE_RECEIPT: receiptPath, CODE_FONT_SIZE: fontSize } = process.env;
assert.match(stage ?? "", /^\/private\/tmp\/eft383\.[^/]+$/);
assert.ok(app?.startsWith("/"), "CODE_APP: a checkout with a built desktop");
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
assert.ok(!fontSize || (+fontSize >= 10 && +fontSize <= 18), "CODE_FONT_SIZE: 10–18, as the renderer allows");
const [a, b] = blockList.split(" ");
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const pasteboard = join(dirname(fileURLToPath(import.meta.url)), "../terminal/pasteboard.js");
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
const board = (args) => JSON.parse(execFileSync("osascript", ["-l", "JavaScript", pasteboard, ...args], { encoding: "utf8" }));
const pasted = () => execFileSync("pbpaste", { encoding: "utf8" });

// The owner builds its first Board in the background; a client that asks earlier is told there is none.
const boardReady = () => new Promise(done => {
  const sock = createConnection(join(process.env.REX_EFFORT_STATE, "serve.sock"));
  let buffer = "";
  const finish = ready => { sock.destroy(); done(ready); };
  sock.on("error", () => finish(false));
  sock.on("close", () => done(false));
  sock.setTimeout(3000, () => finish(false));
  sock.on("data", data => {
    buffer += data;
    const reply = buffer.split("\n").slice(0, -1).map(line => JSON.parse(line)).find(frame => frame.id === 1);
    if (!reply) return;
    const rows = reply.result?.blocks ?? [];
    finish([a, b].every(id => rows.some(row => row.id === id && row.transcript)));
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

const rel = (r, f) => [r.x - f.x, r.y - f.y, r.width, r.height].map(v => Math.round(v * 10) / 10);
const web = {
  select: async id => {
    await page.locator(`[data-sidebar-row="${id}"]`).first().click();
    await page.waitForURL(url => url.pathname.endsWith(encodeURIComponent(id)));
  },
  /** Every code block on screen: language, code, wrap, and its frame and buttons' geometry. */
  read: () => page.evaluate(() => [...document.querySelectorAll(".chat-markdown-codeblock")].map(el => {
    const box = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const buttons = [...el.querySelectorAll('[role="toolbar"] button')];
    const pre = el.querySelector("pre");
    const prose = el.closest(".chat-markdown")?.querySelector("p");
    return {
      language: el.querySelector(".chat-markdown-codeblock-header")?.innerText.trim(),
      code: pre?.innerText.replace(/\n$/, ""),
      wrapped: el.dataset.wrap === "true",
      frame: box(el),
      header: box(el.querySelector(".chat-markdown-codeblock-header")),
      buttons: buttons.map(e => ({ name: e.getAttribute("aria-label"), pressed: e.getAttribute("aria-pressed"), box: box(e) })),
      font: pre && parseFloat(getComputedStyle(pre).fontSize),
      proseFont: prose && parseFloat(getComputedStyle(prose).fontSize),
    };
  })),
  press: async (n, name) => page.locator(".chat-markdown-codeblock").nth(n).getByRole("button", { name, exact: true }).click(),
};

// ---- Rune.
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const target = id => `local:${part(effort)}:${part(id)}`;
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune() {
  log("binary", { path: binary, sha256: createHash("sha256").update(readFileSync(binary)).digest("hex") });
  const runeState = join(stage, "rune-state");
  if (fontSize) writeFileSync(join(runeState, "client-settings.json"), JSON.stringify({ "rex-effort:client-settings": { fontSizeCode: +fontSize } }));
  const child = spawn(binary, ["--inspect-socket", "stdin", "--size", `${SIZE.width}x${SIZE.height}`, "--theme", "dark"], {
    env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: runeState,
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
  const box = n => n?.bounds && { x: n.bounds[0], y: n.bounds[1], width: n.bounds[2], height: n.bounds[3] };
  /** The open worker's blocks, in order, read as the renderer's are. */
  const read = async id => {
    const t = await tree();
    const prefix = `code-block:${target(id)}:message:`;
    return t.nodes.filter(n => n.key?.startsWith(prefix) && /:\d+$/.test(n.key) && n.role === "group").map(f => {
      const wrap = node(t, `${f.key}:wrap`), copy = node(t, `${f.key}:copy`);
      return {
        key: f.key,
        code: node(t, `${f.key}:code`)?.name,
        wrapped: wrap?.states?.includes("checked") ?? false,
        frame: box(f),
        buttons: [wrap, copy].map(n => ({ key: n.key, name: n.name, description: n.description, box: box(n) })),
      };
    });
  };
  await rpc("hello");
  if (process.env.CODE_RECORD !== "0") await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 120 });
  return { child, rpc, tree, node, press, read };
}

async function axPoint(step, ids) {
  if (receiptPath) {
    rmSync(`${receiptPath}.done`, { force: true });
    writeFileSync(receiptPath, JSON.stringify({ pid: rune.child.pid, step, ids, written: new Date().toISOString() }) + "\n");
    log("receipt", { path: receiptPath, pid: rune.child.pid, step, ids });
    const deadline = performance.now() + Number(process.env.CODE_RECEIPT_SECS ?? 0) * 1000;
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

/** Both clients' blocks for a worker, compared: same code, languages, wrap state and button geometry. */
async function compare(step, id, expected) {
  const shown = await until(`${step}: the renderer's ${expected} blocks`, async () => { const v = await web.read(); return v.length === expected && v; });
  await delay(500);
  await page.screenshot({ path: join(out, `electron-${step}.png`) });
  const fields = { step, blocks: shown.map(s => ({ language: s.language, wrapped: s.wrapped, font: s.font, proseFont: s.proseFont,
    header: rel(s.header, s.frame), buttons: s.buttons.map(x => [x.name, ...rel(x.box, s.frame)]) })) };
  if (fontSize) for (const s of shown) assert.equal(s.font, +fontSize, `${step}: the renderer's code at ${fontSize}px`);
  if (rune) {
    const native = await until(`${step}: Rune's ${expected} blocks`, async () => { const v = await rune.read(id); return v.length === expected && v; });
    await rune.rpc("snap", { path: join(out, `rune-${step}.png`) });
    writeFileSync(join(out, `rune-${step}-tree.json`), JSON.stringify((await rune.tree()).tree, null, 1));
    native.forEach((r, n) => {
      const w = shown[n];
      assert.equal(r.code, w.code, `${step} block ${n}: the same code`);
      assert.equal(r.wrapped, w.wrapped, `${step} block ${n}: the same wrap state`);
      assert.equal(r.buttons[0].name, w.buttons.at(-2).name, `${step} block ${n}: Wrap's name`);
      assert.equal(r.buttons[1].name, w.buttons.at(-1).name, `${step} block ${n}: Copy's name`);
      for (const x of r.buttons) assert.ok(x.description && !x.description.includes(r.code), `${x.key}: help without the code`);
      // The buttons sit where the renderer's do, from the frame's top right, within a point.
      const right = (bx, f) => [f.x + f.width - (bx.x + bx.width), bx.y - f.y, bx.width, bx.height];
      right(r.buttons[1].box, r.frame).forEach((v, k) => assert.ok(Math.abs(v - right(w.buttons.at(-1).box, w.frame)[k]) <= 1, `${step} block ${n}: Copy's place`));
    });
    fields.rune = native.map(r => ({ key: r.key, wrapped: r.wrapped, frame: r.frame, buttons: r.buttons.map(x => [x.key, x.name]) }));
    fields.matched = "rune = renderer";
  }
  log("step", fields);
  return shown;
}

let saved = null;
try {
  await until("the stage's Board with both transcripts", boardReady);
  await until("the gateway", () => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false));
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: "dark",
    permissions: ["clipboard-read", "clipboard-write"], recordVideo: { dir: out, size: SIZE } });
  if (fontSize) await context.addInitScript(size => {
    const key = "rex-effort:client-settings";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), fontSizeCode: size }));
  }, +fontSize);
  page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/local/${encodeURIComponent(effort)}/${encodeURIComponent(a)}`);
  if (binary) rune = await openRune();
  const select = async id => { await web.select(id); if (rune) await rune.press(`worker:${target(id)}`); };

  await page.locator(`[data-sidebar-row="${a}"]`).first().waitFor({ timeout: 30000 });
  await select(a);
  const first = await compare("1-worker-a", a, 2);
  const blockA = rune && (await rune.read(a))[0].key;
  if (rune) await axPoint("1-worker-a", [blockA, `${blockA}:wrap`, `${blockA}:copy`, `${blockA}:actions`]);

  // Wrap lines off on A's second block (the long one), in both.
  await web.press(1, first[1].buttons.at(-2).name);
  if (rune) await rune.press(`${(await rune.read(a))[1].key}:wrap`);
  await compare("2-unwrapped", a, 2);

  // Copy, with the person's pasteboard saved first and put back after. CODE_COPY=0 leaves the
  // pasteboard alone (an offscreen rehearsal while someone works at the Mac).
  if (process.env.CODE_COPY !== "0") {
  saved = board(["save", join(stage, "pasteboard.json")]);
  log("pasteboard-saved", saved);
  await web.press(0, "Copy code");
  const webCopied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null) ?? pasted();
  assert.equal(webCopied, first[0].code, "the renderer copies the first block's code");
  if (rune) {
    await rune.press(`${blockA}:copy`);
    await until("Rune's Copied", async () => rune.node(await rune.tree(), `${blockA}:copy`)?.name === "Copied");
    assert.equal(pasted(), first[0].code, "Rune copies the same code");
    await rune.rpc("snap", { path: join(out, "rune-3-copied.png") });
    await until("Rune's Copy again", async () => rune.node(await rune.tree(), `${blockA}:copy`)?.name === "Copy code", 5000);
  }
  log("step", { step: "3-copied", copied: "rune = renderer = block code" });
  }

  // Worker B: its own blocks and keys; A's wrap state is not carried over.
  await select(b);
  await compare("4-worker-b", b, 1);
  if (rune) assert.ok(!(await rune.tree()).nodes.some(n => n.key?.startsWith(`code-block:${target(a)}:`)), "only B's blocks while B is open");
  await select(a);
  await compare("5-back-to-a", a, 2);
  log("done", { out });
} catch (error) {
  await page?.screenshot({ path: join(out, "electron-failure.png") }).catch(() => {});
  if (rune) {
    await rune.rpc("snap", { path: join(out, "rune-failure.png") }).catch(() => {});
    await rune.tree().then(t => writeFileSync(join(out, "rune-failure-tree.json"), JSON.stringify(t.tree))).catch(() => {});
  }
  throw error;
} finally {
  if (saved) {
    const back = board(["restore", join(stage, "pasteboard.json")]);
    rmSync(join(stage, "pasteboard.json"), { force: true });
    log("pasteboard-restored", { same: JSON.stringify(back) === JSON.stringify(saved), back });
  }
  if (rune) {
    await rune.rpc("record.stop").catch(error => log("record-stop", { message: error.message }));
    await rune.rpc("quit", { confirm: true }).catch(() => rune.child.kill());
    await delay(500);
    if (rune.child.exitCode === null) rune.child.kill();
  }
  await context?.close();
  const video = readdirSync(out).find(f => f.endsWith(".webm") && f !== "electron.webm");
  if (video) renameSync(join(out, video), join(out, "electron.webm"));
  await browser?.close();
  try { process.kill(-gateway.pid, "SIGTERM"); } catch { /* already gone */ }
}
