// The paired code-block proof (EFT-383) on scripts/code-block/stage.sh: the packaged Electron reference
// (the stage's test-bundle clone, a private profile, driven over CDP and recorded by screencast) and the
// bare Rune binary (private EFFORT_RUNE_STATE, its inspector, its own recording) open the same staged
// workers in lockstep. Each worker's transcript is synthetic and holds fenced blocks. Every step reads
// what both draw (language, code, wrap state, button names, geometry from the frame's top right, the
// code and prose font sizes) and asserts they agree; then Wrap lines is pressed in both, and, only with
// CODE_COPY=1, Copy code. Nothing a block shows is run. Hold mac-live-slot. Source the stage's env.sh:
//
//   CODE_RUNE=/abs/effort-rune CODE_PLAYWRIGHT=/abs/dir-with-playwright-core CODE_CDP_PORT=N \
//     CODE_BRIDGE_PORT=N [CODE_COPY=1] [CODE_FONT_SIZE=16] [CODE_AX=/abs/proxy] [CODE_AX_WAIT=S] node scripts/code-block/pair.mjs
//
// CODE_COPY=1 lets both clients write the OS pasteboard: it is snapshotted first into the 0700 stage
// (terminal/pasteboard.js), restored after, also after a failure or Ctrl-C, and its digest compared;
// only the stage's synthetic code is ever copied. CODE_FONT_SIZE saves that monospace size in both
// clients first (the renderer's `rex-effort:client-settings`) and checks it reaches code, not prose.
// At each AX point Rune's PID, binary and the host-scoped Wrap and Copy IDs are written to
// evidence/receipt-<step>.json, and Electron's same buttons from its CDP accessibility tree. CODE_AX=PROXY
// asks the trusted AX collector's proxy for those IDs (evidence/ax-<step>.json); CODE_AX_WAIT=SECONDS
// holds both windows open there until evidence/continue exists or the time is up.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const env0 = process.env;
const { CODE_STAGE: stage, CODE_EFFORT: effort, CODE_BLOCKS: blockList, CODE_ELECTRON: electronApp,
  CODE_SOURCE_APP: sourceApp, CODE_RUNE: rune, CODE_FONT_SIZE: fontSize } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft383\.[^/]+$/);
assert.equal(statSync(stage).mode & 0o777, 0o700, "the stage is private");
assert.ok(rune?.startsWith("/") && existsSync(rune), "CODE_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.CODE_CDP_PORT), bridgePort = Number(env0.CODE_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}: leased, never the dev gateway's`);
assert.ok(!fontSize || (+fontSize >= 10 && +fontSize <= 18), "CODE_FONT_SIZE: 10–18, as the renderer allows");
const copy = env0.CODE_COPY === "1";
const [a, b] = blockList.split(" ");
const out = join(stage, "evidence");
const runeState = join(stage, "rune-state");
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((Date.now() - t0) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "pair.jsonl"), line + "\n", { flag: "a" });
};
const until = async (what, read, ms = 40000) => {
  const deadline = performance.now() + ms;
  for (;;) {
    let last;
    try { last = await read(); } catch (error) { if (performance.now() >= deadline) throw error; }
    if (last) return last;
    assert.ok(performance.now() < deadline, `never saw ${what}`);
    await delay(200);
  }
};
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
/** One digest of a folder: every file's relative path and bytes, in sorted order. */
const tree = dir => {
  const h = createHash("sha256");
  for (const f of readdirSync(dir, { recursive: true }).sort()) {
    const p = join(dir, f);
    if (statSync(p).isFile()) h.update(`${f}\0`).update(readFileSync(p));
  }
  return h.digest("hex");
};
const plist = key => execFileSync("plutil", ["-extract", key, "raw", "-o", "-", join(electronApp, "Contents/Info.plist")], { encoding: "utf8" }).trim();
const require = createRequire(join(env0.CODE_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");
const front = () => execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" })
  .match(/(?:bundleID|"CFBundleIdentifier")="([^"]+)"/)?.[1] ?? null;

// ---- The pasteboard: untouched unless CODE_COPY=1, then snapshotted, and restored on every way out.
const board = (...args) => JSON.parse(execFileSync("osascript", ["-l", "JavaScript",
  join(dirname(fileURLToPath(import.meta.url)), "../terminal/pasteboard.js"), ...args], { encoding: "utf8" }));
const snapshot = join(stage, "pasteboard.json");
let saved = null;
const restore = () => {
  if (!saved) return;
  const back = board("restore", snapshot);
  rmSync(snapshot, { force: true });
  log("pasteboard-restored", { same: JSON.stringify(back) === JSON.stringify(saved), back });
  saved = null;
};
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { try { restore(); } finally { process.exit(130); } });
const before = { front: front(), pasteboard: board("digest") };
log("stage", { host: "local", stage, effort, workers: { A: a, B: b }, ports: { cdp: cdpPort, bridge: bridgePort },
  electron: { app: electronApp, bundle: plist("CFBundleIdentifier"), version: plist("CFBundleShortVersionString"), source: sourceApp,
    renderer: tree(join(electronApp, "Contents/Resources/app/out/renderer")), executable: sha(join(electronApp, "Contents/MacOS/Effort")) },
  rune: { binary: rune, sha256: sha(rune), state: runeState }, copy, fontSize: fontSize ?? null, before });

const opened = new Set();
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const target = id => `local:${part(effort)}:${part(id)}`;
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];

// ---- Electron, over CDP, on its own profile.
async function openElectron() {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`], { env, stdio: "ignore", detached: true });
  opened.add(child);
  log("electron-started", { pid: child.pid });
  const browser = await until("Electron's CDP", () => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null));
  const page = await until("Electron's window", () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("file:")));
  await page.waitForLoadState("domcontentloaded");
  if (fontSize) {
    await page.evaluate(size => {
      const key = "rex-effort:client-settings";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), fontSizeCode: size }));
    }, +fontSize);
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
  }
  const frames = join(out, "electron-frames");
  mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const stamps = [];
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = `f${String(stamps.length + 1).padStart(5, "0")}.jpg`;
    writeFileSync(join(frames, file), Buffer.from(data, "base64"));
    stamps.push([file, metadata.timestamp]);
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 820 });
  const read = () => page.evaluate(() => [...document.querySelectorAll(".chat-markdown-codeblock")].map(el => {
    const box = e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(v => +v.toFixed(2)); };
    const buttons = [...el.querySelectorAll('[role="toolbar"] button')];
    const pre = el.querySelector("pre");
    const prose = el.closest(".chat-markdown")?.querySelector("p");
    return {
      language: el.querySelector(".chat-markdown-codeblock-header")?.innerText.trim(),
      code: pre?.innerText.replace(/\n$/, ""), wrapped: el.dataset.wrap === "true", frame: box(el),
      buttons: buttons.map(e => ({ name: e.getAttribute("aria-label"), pressed: e.getAttribute("aria-pressed"), box: box(e) })),
      font: pre && parseFloat(getComputedStyle(pre).fontSize), proseFont: prose && parseFloat(getComputedStyle(prose).fontSize),
    };
  }));
  /** The code-block buttons as Chromium's accessibility tree exposes them, in document order. */
  const ax = async () => (await cdp.send("Accessibility.getFullAXTree")).nodes
    .filter(n => n.role?.value === "button" && /^(Disable line wrap|Wrap lines|Copy code|Copied)$/.test(n.name?.value ?? ""))
    .map(n => ({ role: n.role.value, name: n.name.value, pressed: n.properties?.find(p => p.name === "pressed")?.value?.value ?? null }));
  const quit = async () => {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await browser.close().catch(() => {});
    process.kill(child.pid, "SIGTERM");
    await until("Electron quitting", () => child.exitCode !== null || child.signalCode !== null, 20000);
    if (stamps.length > 1) {
      const list = stamps.map(([file, t], i) => `file '${file}'\nduration ${Math.max(0.01, (stamps[i + 1]?.[1] ?? t + 1) - t).toFixed(3)}`).join("\n");
      writeFileSync(join(frames, "list.txt"), `${list}\nfile '${stamps.at(-1)[0]}'\n`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "24", join(out, "electron.mp4")]);
    }
    rmSync(frames, { recursive: true, force: true });
    log("electron-quit", { pid: child.pid, exit: child.exitCode, signal: child.signalCode, frames: stamps.length,
      firstFrame: stamps[0] ? Math.round(stamps[0][1] * 1000) : null });
    return stamps[0] ? Math.round(stamps[0][1] * 1000) : null;
  };
  return {
    page, read, ax, quit,
    window: await page.evaluate(() => [innerWidth, innerHeight]),
    // The packaged window routes by hash; a fresh profile has no effort chosen, so open the worker's route.
    select: async id => {
      await page.evaluate(r => { location.hash = r; }, `#/local/${encodeURIComponent(effort)}/${encodeURIComponent(id)}`);
      await delay(400);
    },
    press: (n, name) => page.locator(".chat-markdown-codeblock").nth(n).getByRole("button", { name, exact: true }).click(),
    snap: name => page.screenshot({ path: join(out, `electron-${name}.png`) }),
  };
}

// ---- The bare Rune binary, driven by its inspector.
async function openRune(size) {
  if (fontSize) writeFileSync(join(runeState, "client-settings.json"), JSON.stringify({ "rex-effort:client-settings": { fontSizeCode: +fontSize } }));
  // No `--theme`: the window reads the Mac's appearance, as Electron's System does.
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`], {
    env: { ...env0, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: runeState, EFFORT_RUNE_APPS: join(stage, "apps") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  opened.add(child);
  child.stderr.on("data", d => writeFileSync(join(out, "rune.log"), d, { flag: "a" }));
  child.stdin.on("error", () => {});
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tree = async () => { const t = await rpc("tree"); return { ...t, nodes: flatten(t.tree.accessibility) }; };
  const node = (t, key) => t.nodes.find(n => n.key === key);
  const press = async key => {
    for (let attempt = 0; ; attempt++) {
      const t = await until(key, async () => { const t = await tree(); return node(t, key) && t; });
      assert.ok(node(t, key).description, `${key} has help`);
      try { await rpc("action", { revision: t.revision, key, action: "click", awaitFrame: true }); break; }
      catch (error) { if (attempt > 8 || !error.message.includes("stale tree revision")) throw error; await delay(80); }
    }
    await delay(300);
  };
  /** The open worker's blocks, in order, as the renderer's are read. */
  const read = async id => {
    const t = await tree();
    const rect = key => t.tree.elements.find(e => e.key === key)?.rect?.map(v => +v.toFixed(2)) ?? null;
    const prefix = `code-block:${target(id)}:message:`;
    return t.nodes.filter(n => n.key?.startsWith(prefix) && /:\d+$/.test(n.key) && n.role === "group").map(f => {
      const buttons = [node(t, `${f.key}:wrap`), node(t, `${f.key}:copy`)];
      return {
        key: f.key, code: node(t, `${f.key}:code`)?.name, wrapped: buttons[0]?.states?.includes("checked") ?? false, frame: rect(f.key),
        buttons: buttons.map(n => ({ key: n.key, role: n.role, name: n.name, description: n.description, states: n.states ?? [], actions: n.actions, box: rect(n.key) })),
      };
    });
  };
  await rpc("hello");
  const recordAt = Date.now();
  await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 240 });
  const quit = async () => {
    await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
    const asked = rpc("quit", { confirm: true }).then(() => null, e => e.message);
    await until("Rune quitting", () => child.exitCode !== null || child.signalCode !== null, 15000);
    log("rune-quit", { pid: child.pid, exit: child.exitCode, signal: child.signalCode, reply: await Promise.race([asked, delay(0).then(() => "none")]) });
    assert.ok(child.exitCode === 0 && child.signalCode === null, "Rune quit cleanly");
  };
  log("rune-started", { pid: child.pid, recordAt });
  return {
    pid: child.pid, recordAt, tree, node, read, press, quit,
    // A session under Other sessions starts folded: unfold it once so its workers have rows.
    select: async id => {
      const session = `collapse:local:${part(effort)}`;
      const t = await until("the staged session's row", async () => { const t = await tree(); return node(t, session) && t; });
      if (!node(t, `worker:${target(id)}`)) await press(session);
      await press(`worker:${target(id)}`);
    },
    snap: async name => {
      const raw = join(stage, `snap-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1280", raw, "--out", join(out, `rune-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
  };
}

let e, r;
/** Both clients' blocks for a worker, compared after both settle. */
async function compare(step, id, expected) {
  log("mark", { step });
  const shown = await until(`${step}: Electron's ${expected} blocks`, async () => { const v = await e.read(); return v.length === expected && v; });
  const native = await until(`${step}: Rune's ${expected} blocks`, async () => { const v = await r.read(id); return v.length === expected && v; });
  await delay(400);
  await e.snap(step);
  await r.snap(step);
  const rel = (bx, f) => [f[0] + f[2] - (bx[0] + bx[2]), bx[1] - f[1], bx[2], bx[3]];
  native.forEach((n, k) => {
    const w = shown[k];
    assert.equal(n.code, w.code, `${step} block ${k}: the same code`);
    assert.equal(n.wrapped, w.wrapped, `${step} block ${k}: the same wrap state`);
    assert.deepEqual(n.buttons.map(x => x.name), w.buttons.slice(-2).map(x => x.name), `${step} block ${k}: Wrap and Copy names`);
    for (const x of n.buttons) assert.ok(x.description && !x.description.includes(n.code), `${x.key}: help that names no code`);
    rel(n.buttons[1].box, n.frame).forEach((v, i) => assert.ok(Math.abs(v - rel(w.buttons.at(-1).box, w.frame)[i]) <= 1, `${step} block ${k}: Copy's place`));
    if (fontSize) assert.equal(w.font, +fontSize, `${step}: Electron's code at ${fontSize}px`);
  });
  log("step", { step, worker: id, matched: "rune = electron",
    electron: shown.map(w => ({ language: w.language, wrapped: w.wrapped, font: w.font, proseFont: w.proseFont, frame: w.frame, buttons: w.buttons.map(x => [x.name, x.pressed, ...rel(x.box, w.frame)]) })),
    rune: native.map(n => ({ key: n.key, wrapped: n.wrapped, frame: n.frame, buttons: n.buttons.map(x => [x.key, x.name, ...rel(x.box, n.frame)]) })) });
  return { shown, native };
}

/** The host-scoped Wrap and Copy controls on screen, from Rune's tree and Electron's, for the AX collector. */
async function axPoint(step, native) {
  const ids = native.flatMap(n => n.buttons.map(x => x.key));
  const receipt = join(out, `receipt-${step}.json`);
  writeFileSync(receipt, JSON.stringify({ pid: r.pid, binary: rune, sha256: sha(rune), host: "local", step,
    ids, rune: native.flatMap(n => n.buttons.map(({ box, ...x }) => x)), electron: await e.ax() }, null, 1));
  log("receipt", { step, pid: r.pid, receipt, ids });
  // With CODE_AX_WAIT=SECONDS, wait up to that long, both windows open, for `<out>/continue`.
  const deadline = performance.now() + Number(env0.CODE_AX_WAIT ?? 0) * 1000;
  while (!existsSync(join(out, "continue")) && performance.now() < deadline) await delay(500);
  rmSync(join(out, "continue"), { force: true });
  if (!env0.CODE_AX) return;
  // The trusted collector's proxy: `PROXY PID ID…`, the system tree's view of exactly those IDs.
  let code = 0, json = "";
  const run = () => {
    code = 0;
    try { json = execFileSync(env0.CODE_AX, [String(r.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
    catch (error) { code = error.status ?? -1; json = `${error.stdout ?? ""}${error.stderr ?? ""}`; }
  };
  run();
  if (code !== 0) { await delay(1500); run(); } // a window builds its system tree on the first request
  writeFileSync(join(out, `ax-${step}.json`), json);
  log("ax", { step, code, ids: ids.length });
}

let electronStart = null;
try {
  e = await openElectron();
  r = await openRune(e.window);
  await e.select(a); await r.select(a);
  const first = await compare("1-worker-a", a, 2);
  await axPoint("1-worker-a", first.native);

  // Wrap lines off on A's second block (the long one), in both.
  await e.press(1, "Disable line wrap");
  await r.press(`${first.native[1].key}:wrap`);
  const unwrapped = await compare("2-a-unwrapped", a, 2);
  assert.ok(!unwrapped.native[1].wrapped && unwrapped.native[0].wrapped);
  await axPoint("2-a-unwrapped", unwrapped.native);

  if (copy) {
    saved = board("save", snapshot);
    log("pasteboard-saved", saved);
    const pasted = () => execFileSync("pbpaste", { encoding: "utf8" });
    await e.press(0, "Copy code");
    assert.equal(pasted(), first.shown[0].code, "Electron copies the first block's code");
    await r.press(`${first.native[0].key}:copy`);
    await until("Rune's Copied", async () => r.node(await r.tree(), `${first.native[0].key}:copy`)?.name === "Copied", 3000);
    assert.equal(pasted(), first.shown[0].code, "Rune copies the same code");
    await compare("3-copied", a, 2);
    restore();
  }

  // Worker B: its own blocks and keys. Back on A, both clients show its blocks wrapped again.
  await e.select(b); await r.select(b);
  const other = await compare("4-worker-b", b, 1);
  assert.ok(!(await r.tree()).nodes.some(n => n.key?.startsWith(`code-block:${target(a)}:`)), "only B's blocks while B is open");
  await axPoint("4-worker-b", other.native);
  await e.select(a); await r.select(a);
  await compare("5-back-to-a", a, 2);
  log("done", { out });
} catch (error) {
  await e?.snap("failure").catch(() => {});
  await r?.snap("failure").catch(() => {});
  log("failed", { message: error.message });
  process.exitCode = 1;
} finally {
  try { restore(); } catch (error) { log("pasteboard-restore-failed", { message: error.message }); process.exitCode = 1; }
  await r?.quit().catch(error => log("rune-quit-failed", { message: error.message }));
  electronStart = await e?.quit().catch(error => log("electron-quit-failed", { message: error.message }));
  for (const child of opened) if (child.exitCode === null && child.signalCode === null) { child.kill(); log("killed-after-error", { pid: child.pid }); }
  const after = { front: front(), pasteboard: board("digest") };
  if (before.front && after.front !== before.front) {
    execFileSync("osascript", ["-e", `tell application id "${before.front}" to activate`], { stdio: "ignore" });
    after.frontRestored = front();
  }
  const same = JSON.stringify(after.pasteboard) === JSON.stringify(before.pasteboard);
  log("after", { ...after, pasteboardUnchanged: same });
  if (!same) process.exitCode = 1;
  // Side by side, on one clock: each recording starts where its first frame was taken.
  if (r && electronStart && existsSync(join(out, "electron.mp4")) && existsSync(join(out, "rune.mp4"))) {
    const lead = (electronStart - r.recordAt) / 1000;
    execFileSync("ffmpeg", ["-y", "-loglevel", "error",
      "-itsoffset", String(Math.max(0, lead)), "-i", join(out, "electron.mp4"),
      "-itsoffset", String(Math.max(0, -lead)), "-i", join(out, "rune.mp4"),
      "-filter_complex", "[0:v]scale=-2:820,setsar=1[l];[1:v]scale=-2:820,setsar=1[r];[l][r]hstack=inputs=2,format=yuv420p[v]",
      "-map", "[v]", "-r", "24", join(out, "side-by-side.mp4")]);
    log("side-by-side", { file: join(out, "side-by-side.mp4"), electronLeadSeconds: lead });
  }
}
