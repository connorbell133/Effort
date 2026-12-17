// The dictation proof's driver, run by run.sh with DICTATE_LIVE=yes inside a fresh stage.
// 1. Ready, with no microphone: the Electron reference (the staged Effort.app's windowless bridge in
//    headless Chromium) and Rune (the throwaway bundle, through LaunchServices) both open Worker A
//    and show their idle mic. Rune's PID, receipt and idle AX go to evidence/; then it waits for a
//    "go" file in the stage, which only a person's direct confirmation creates.
// 2. On go: the reference dictates the synthetic speech through Chromium's fake microphone (no
//    prompt, no hardware), then Rune's mic is pressed. macOS asks once for this bundle; nothing
//    here answers. On Allow, the speech plays from the speakers (afplay) and the text must land in
//    Worker A's draft; on Don't Allow, the denied notice and the kept draft are the result.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { createInterface } from "node:readline";
import { existsSync, readFileSync, writeFileSync, readdirSync, openSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const env = process.env;
const { OPERATOR_STAGE: stage, OPERATOR_EFFORT: effort, OPERATOR_BLOCK: block, DICTATE_APP: bundle, DICTATE_BUNDLES_DIR: dir } = env;
assert.match(stage ?? "", /^\/tmp\/effort-notify\.[^/]+$/);
const out = join(stage, "evidence");
const minutes = Number(env.WAIT_MINUTES ?? 30);
const binary = join(bundle, "Contents/MacOS/effort-rune");
const socket = join(stage, "inspect.sock");
const wav = join(dir, "speech.wav");
const words = /atlas/i; // the synthetic sentence's own word: "Fix the login redirect in Atlas, ..."
const started = Date.now();
const log = (event, fields = {}) => console.log(JSON.stringify({ t: +((Date.now() - started) / 1000).toFixed(1), event, ...fields }));
const result = { stage, effort, block, bundle, bundleId: env.DICTATE_BUNDLE_ID };
const done = () => writeFileSync(join(out, "dictate-result.json"), JSON.stringify(result, null, 2));
// Raw draft text stays in a private file, never in a log or the result: only whether the phrase is in it.
mkdirSync(join(out, "private"), { recursive: true, mode: 0o700 });
const keep = (name, text) => writeFileSync(join(out, "private", `${name}.txt`), text ?? "", { mode: 0o600 });
// A stop signal still runs the cleanup below (recording finalized, apps quit).
let signalled = false;
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { signalled = true; log("signal", { sig }); });

// The reference: the staged Effort.app's own bridge, windowless, on a free port other than 5199.
const port = await new Promise(ok => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
assert.notEqual(port, 5199);
const electron = spawn(join(dir, "apps/Effort.app/Contents/MacOS/Effort"), [], {
  env: { ...env, REX_EFFORT_WINDOWLESS_BRIDGE: "1", REX_EFFORT_USER_DATA: join(stage, "electron-profile"), REX_EFFORT_HTTP_PORT: String(port) },
  stdio: ["ignore", openSync(join(out, "electron.log"), "a"), openSync(join(out, "electron.log"), "a")],
});
const pw = readdirSync(join(env.HOME, ".npm/_npx")).map(d => join(env.HOME, ".npm/_npx", d, "node_modules/playwright")).find(existsSync);
const { chromium } = await import(join(pw, "index.mjs"));
let browser, conn, pid;
const alive = () => { try { return pid && process.kill(pid, 0); } catch { return false; } };
const go = () => existsSync(join(stage, "go"));
try {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch {} await delay(200); }
  // An installed Chromium, named explicitly: nothing is downloaded.
  const shell = env.DICTATE_CHROMIUM ?? readdirSync(join(env.HOME, "Library/Caches/ms-playwright")).filter(d => /^chromium_headless_shell-\d+$/.test(d)).sort().reverse()
    .map(d => join(env.HOME, "Library/Caches/ms-playwright", d, "chrome-headless-shell-mac-arm64/chrome-headless-shell")).find(existsSync);
  result.chromium = shell;
  browser = await chromium.launch({ executablePath: shell, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", recordVideo: { dir: join(out, "electron-video"), size: { width: 1280, height: 800 } } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/local/${encodeURIComponent(effort)}/${encodeURIComponent(block)}`);
  const refMic = page.getByRole("button", { name: /^(Dictate|Stop dictating|Download|Downloading|Speech|Microphone)/ }).first();
  await refMic.waitFor({ timeout: 30000 });
  result.reference = { port, idle: await refMic.ariaSnapshot(), label: await refMic.getAttribute("aria-label") };
  await page.screenshot({ path: join(out, "electron-0-idle.png") });
  log("reference-ready", result.reference);

  // Rune, through LaunchServices so macOS can attribute the microphone to this bundle.
  const runeEnv = { EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"), EFFORT_RUNE_APPS: join(dir, "apps"),
    REX_EFFORT_ENGINE_EXECUTABLE: join(stage, "engine") };
  const all = { ...env, ...runeEnv };
  const pass = ["PATH", "HOME", "REX_SERVER", "REX_CONFIG", "REX_EFFORT_HOME", "REX_EFFORT_STATE", "OPERATOR_ENGINE_ENTRY", ...Object.keys(runeEnv)];
  execFileSync("open", ["-n", "-a", bundle, "--stdout", "/dev/null", "--stderr", join(out, "rune-stderr.log"),
    ...pass.filter(k => all[k] !== undefined).flatMap(k => ["--env", `${k}=${all[k]}`]), "--args", "--inspect-socket", socket, "--size", "1280x800", "--theme", "dark"]);
  for (let i = 0; i < 100 && !pid; i++) {
    try { pid = Number(execFileSync("pgrep", ["-nf", `${binary} --inspect-socket ${socket}`], { encoding: "utf8" }).trim()); } catch { await delay(100); }
  }
  assert.ok(pid > 1, "Rune launched through open");
  for (let i = 0; i < 100 && !existsSync(socket); i++) await delay(100);
  conn = createConnection(socket);
  await new Promise((ok, fail) => { conn.once("connect", ok); conn.once("error", fail); });
  const pending = new Map();
  let next = 0;
  createInterface({ input: conn }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch {} });
  const rpc = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 8000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : ok(r.result); });
    conn.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const flatten = n => [n, ...(n.children ?? []).flatMap(flatten)];
  const nodes = async () => flatten((await rpc("tree")).tree.accessibility);
  const node = async key => (await nodes()).find(n => n.key === key);
  const press = async key => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const { revision } = await rpc("tree");
      try { return await rpc("action", { revision, key, action: "click", awaitFrame: true }); }
      catch (e) {
        if (!/stale tree revision/.test(e.message)) throw e;
        log("stale-retry", { key: key.split(":")[0], attempt });
        await rpc("wait", { idle: true, timeout: 2 }).catch(() => {}); // a fresh frame, then a fresh tree
      }
    }
    throw Error(`${key} stayed stale`);
  };
  const suffix = `local:${encodeURIComponent(effort)}:${encodeURIComponent(block)}`;
  const k = purpose => `${purpose}:${suffix}`;
  await rpc("hello");
  // Open Worker A: its folder starts closed.
  for (let i = 0; i < 200 && !(await node(k("worker"))); i++) {
    const toggle = await node(`collapse:local:${encodeURIComponent(effort)}`);
    if (toggle?.name?.startsWith("Expand")) await press(toggle.key).catch(() => {});
    await delay(100);
  }
  await press(k("worker"));
  let mic;
  for (let i = 0; i < 100 && !(mic = await node(k("dictate"))); i++) await delay(100);
  assert.ok(mic, "Rune shows Worker A's mic");
  const ids = [k("worker"), k("composer"), k("dictate"), k("send")];
  const receipt = { pid, binary, bundleId: env.DICTATE_BUNDLE_ID, stage, effort, block, ids, axProxy: "/tmp/effort-port-review.0mCE5N/trusted-ax-proxy" };
  writeFileSync(join(out, "pid-receipt.json"), JSON.stringify(receipt, null, 2));
  // The trusted AX reader, on this process only. A window in the back shows AppKit only its
  // frame, so Rune comes forward for the read (retried while the tree warms) and the app that
  // was in front gets focus back.
  const frontApp = () => { try {
    return /(?:CFBundleIdentifier|bundleID)"?="([^"]+)"/.exec(execFileSync("lsappinfo", ["info", "-only", "bundleid",
      execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" }))?.[1];
  } catch { return undefined; } };
  const ax = async name => {
    if (!env.DICTATE_AX) return null;
    const before = frontApp();
    let json;
    for (let attempt = 0; attempt < 6; attempt++) {
      try { execFileSync("open", ["-b", env.DICTATE_BUNDLE_ID]); } catch {}
      await delay(attempt ? 700 : 400);
      try { json = execFileSync(env.DICTATE_AX, [String(pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
      catch (e) { json = e.stdout || JSON.stringify({ code: e.status ?? -1, stderr: String(e.stderr ?? "") }); }
      try { if (JSON.parse(json).controls?.length) break; } catch {}
    }
    if (before && before !== env.DICTATE_BUNDLE_ID && before !== "com.apple.loginwindow") { try { execFileSync("open", ["-b", before]); } catch {} }
    writeFileSync(join(out, `ax-${name}.json`), json);
    log("ax", { name, front: before ?? null, file: join(out, `ax-${name}.json`) });
    return join(out, `ax-${name}.json`);
  };
  result.rune = { pid, idle: { name: mic.name, description: mic.description, role: mic.role, states: mic.states, actions: mic.actions }, axIdle: await ax("idle") };
  await rpc("snap", { path: join(out, "rune-0-idle.png") });
  log("READY", { pid, receipt: join(out, "pid-receipt.json"), runeMic: result.rune.idle, referenceMic: result.reference.label,
    next: `touch ${join(stage, "go")} once a person is at the Mac to answer the microphone prompt` });
  done();

  const deadline = Date.now() + minutes * 60_000;
  while (!go() && !signalled && Date.now() < deadline && alive()) await delay(500);
  if (!go()) { log("no-go", { minutes }); result.live = false; done(); process.exitCode = 3; throw Error("no go"); }
  result.live = true;

  // The reference, on Chromium's fake microphone: the same sentence, no hardware.
  await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 240 }).catch(e => log("rune-record-failed", { message: e.message }));
  const area = page.getByRole("textbox").last();
  await refMic.click();
  await page.waitForFunction(() => /atlas/i.test([...document.querySelectorAll("textarea")].map(t => t.value).join(" ")), null, { timeout: 60000 })
    .catch(() => log("reference-no-text"));
  await page.screenshot({ path: join(out, "electron-1-recording.png") });
  const stopRef = page.getByRole("button", { name: /^Stop dictating/ });
  result.reference.recording = await stopRef.ariaSnapshot().catch(() => null);
  await stopRef.click().catch(() => {});
  await delay(1500);
  const refDraft = await area.inputValue();
  keep("reference-draft", refDraft);
  result.reference.heard = words.test(refDraft);
  await page.screenshot({ path: join(out, "electron-2-done.png") });
  log("reference-done", { heard: result.reference.heard });

  // Rune: the one prompt. Nothing here answers it.
  writeFileSync(join(out, "prompted"), new Date().toISOString());
  await press(k("dictate"));
  log("PROMPT", { app: env.DICTATE_APP_NAME, bundleId: env.DICTATE_BUNDLE_ID, pid, ask: "Click Allow on macOS's microphone prompt for this app" });
  // "checked" is the open microphone only: while macOS asks, the mic says it is waiting.
  let state;
  for (let i = 0; i < 1200; i++) {
    const n = await nodes();
    const m = n.find(x => x.key === k("dictate"));
    const notice = n.find(x => x.key === k("dictate-error"));
    if (m?.name === "Waiting for microphone access" && !result.rune.asking) {
      result.rune.asking = { at: new Date().toISOString(), mic: m };
      log("ASKING", { mic: m.name, description: m.description, states: m.states });
    }
    if (m?.states?.includes("checked")) { state = "recording"; result.rune.recording = { at: new Date().toISOString(), mic: m }; break; }
    if (notice) { state = "denied"; result.rune.denied = { notice, mic: m, draftChars: (n.find(x => x.key === k("composer"))?.value ?? "").length }; break; }
    await delay(250);
  }
  log("permission", { state: state ?? "no answer in 5 min" });
  if (state === "recording") {
    // The timer runs on captured audio's clock: wait for it to pass a second before speaking.
    for (let i = 0; i < 40; i++) {
      const m = await node(k("dictate"));
      if (m?.children?.some(c => /^0:0[1-9]$/.test(c.name ?? ""))) break;
      await delay(100);
    }
    await rpc("snap", { path: join(out, "rune-1-recording.png") });
    result.rune.spokeAt = new Date().toISOString();
    log("speaking", { at: result.rune.spokeAt });
    execFileSync("afplay", [wav]);
    // Still recording (it stops itself after 10 s of quiet): the AX read of the recording mic.
    result.rune.axRecording = await ax("recording");
    let draft = "";
    for (let i = 0; i < 120 && !words.test(draft); i++) { draft = (await node(k("composer")))?.value ?? ""; await delay(250); }
    // The witness, written before the stop: the phrase reached the draft, and the worker got
    // nothing (a send would type into its terminal and clear the draft).
    const worker = (() => { try { return execFileSync("rex", ["--autostart=false", "block", "capture", "-s", env.OPERATOR_SESSION, "-b", block, "--trim"], { encoding: "utf8", timeout: 3000 }); } catch { return null; } })();
    result.rune.witness = { at: new Date().toISOString(), heard: words.test(draft), draftChars: draft.length,
      unsent: worker === null ? null : !words.test(worker), mic: (await node(k("dictate")))?.name };
    keep("rune-draft-before-stop", draft);
    done();
    log("witness", result.rune.witness);
    await press(k("dictate"));
    await rpc("wait", { idle: true, timeout: 3 }).catch(() => {});
    const after = (await node(k("composer")))?.value ?? "";
    keep("rune-draft-after-stop", after);
    result.rune.afterStop = { heard: words.test(after), kept: after.length >= draft.length };
    result.rune.stopped = await node(k("dictate"));
    result.rune.axStopped = await ax("stopped");
    result.pass = !!(result.rune.witness.heard && result.rune.witness.unsent !== false && result.rune.afterStop.heard && result.reference.heard);
  } else if (state === "denied") {
    result.rune.axDenied = await ax("denied");
    result.pass = true; // the denial path, as asked: notice, no crash, draft kept
  }
  await rpc("snap", { path: join(out, "rune-2-done.png") });
  log(result.pass ? "PASS" : "FAIL", { state, witness: result.rune.witness ?? null, afterStop: result.rune.afterStop ?? null, reference: result.reference.heard ?? null });
} catch (e) {
  result.error = String(e?.message ?? e);
  log("error", { message: result.error });
  process.exitCode = 1;
} finally {
  done();
  // The window recording is finalized before the app goes, so the file is whole.
  if (conn && alive()) {
    const rpcEnd = (m, p = {}) => new Promise(ok => {
      const id = 9000 + Math.floor(Math.random() * 999);
      const t = setTimeout(() => ok(null), 8000);
      createInterface({ input: conn }).on("line", l => { try { const r = JSON.parse(l); if (r.id === id) { clearTimeout(t); ok(r); } } catch {} });
      conn.write(JSON.stringify({ jsonrpc: "2.0", id, method: m, params: p }) + "\n");
    });
    log("record-stop", { reply: !!(await rpcEnd("record.stop")) });
    await rpcEnd("quit");
    for (let i = 0; i < 30 && alive(); i++) await delay(100);
  }
  if (conn) conn.end();
  if (pid && alive()) { try { process.kill(pid); } catch {} }
  await browser?.close().catch(() => {});
  electron.kill();
  // Side by side, for review: the reference left, Rune right.
  try {
    const ref = readdirSync(join(out, "electron-video")).find(f => f.endsWith(".webm"));
    if (ref && existsSync(join(out, "rune.mp4")))
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", join(out, "electron-video", ref), "-i", join(out, "rune.mp4"),
        "-filter_complex", "[0:v]scale=-2:800[a];[1:v]scale=-2:800[b];[a][b]hstack", join(out, "side-by-side.mp4")]);
  } catch (e) { log("side-by-side-failed", { message: e.message }); }
}
