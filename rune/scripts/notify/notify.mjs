// The notification proof's driver, run by run.sh inside a fresh stage. Rune (the throwaway .app)
// reads the stage, seeds, and posts Worker A's question when it arrives. Nothing here clicks: this
// only watches, through Rune's inspector socket and macOS's own log for this bundle, and records
// whether a banner click opened exactly local / the stage effort / Worker A.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { writeFileSync, existsSync, readFileSync, createWriteStream } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { OPERATOR_STAGE: stage, OPERATOR_EFFORT: effort, OPERATOR_BLOCK: block, RUNE_APP: bundle } = process.env;
assert.match(stage ?? "", /^\/tmp\/effort-notify\.[^/]+$/);
const out = join(stage, "evidence");
const socket = join(stage, "inspect.sock");
const minutes = Number(process.env.WAIT_MINUTES ?? 5);
const binary = join(bundle, "Contents/MacOS/effort-rune");
const locked = /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(execFileSync("ioreg", ["-n", "Root", "-d1", "-a"], { encoding: "utf8" }));
if (locked) throw Error("The console is locked: no native window is launched.");
// Launched in front, then the app that was in front gets focus back before the question, so the
// banner arrives while Rune is not frontmost.
const frontApp = () => /(?:"CFBundleIdentifier"=|bundleID=)"([^"]+)"/.exec(
  execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" }))?.[1];
const frontBefore = frontApp();
const started = Date.now();
const log = (event, fields = {}) => console.log(JSON.stringify({ t: +((Date.now() - started) / 1000).toFixed(1), event, ...fields }));
// Rune's stderr goes straight to a file from the start, so a stop never loses it.
const errFile = join(out, "rune-stderr.log");
const args = ["--inspect-socket", socket, "--size", "1280x800", "--theme", "dark"];
const runeEnv = { EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"),
  REX_EFFORT_ENGINE_EXECUTABLE: join(stage, "engine-tee") };
// Through LaunchServices, so macOS can find and validate the app (see run.sh). The environment
// reaches it with --env; its stderr goes straight to a file, so a stop never loses it.
const env = { ...process.env, ...runeEnv };
const pass = ["PATH", "HOME", "REX_SERVER", "REX_CONFIG", "REX_EFFORT_HOME", "REX_EFFORT_STATE", "OPERATOR_ENGINE_ENTRY", ...Object.keys(runeEnv)];
execFileSync("open", ["-n", "-a", bundle, "--stdout", "/dev/null", "--stderr", errFile,
  ...pass.filter(k => env[k] !== undefined).flatMap(k => ["--env", `${k}=${env[k]}`]), "--args", ...args]);
let pid;
for (let i = 0; i < 100 && !pid; i++) {
  // The app's path is this run's own, and the socket this stage's.
  try { pid = Number(execFileSync("pgrep", ["-nf", `${binary} --inspect-socket ${socket}`], { encoding: "utf8" }).trim()); } catch { await delay(100); }
}
assert.ok(pid > 1, "the app launched through open");
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
const stderrText = () => { try { return readFileSync(errFile, "utf8"); } catch { return ""; } };
// macOS's own record of the permission request, for this bundle only (read-only).
const auth = { requested: null, refused: null, prompt: null, granted: null, delivered: [] };
const appName = process.env.APP_NAME;
const logFile = createWriteStream(join(out, "usernotifications.log"));
const stream = spawn("/usr/bin/log", ["stream", "--style", "compact", "--predicate",
  `(subsystem == "com.apple.UserNotifications" OR process IN {"usernoted", "NotificationCenter", "UserNotificationCenter"}) AND eventMessage CONTAINS "${process.env.RUNE_BUNDLE_ID}"`],
  { stdio: ["ignore", "pipe", "ignore"] });
createInterface({ input: stream.stdout }).on("line", line => {
  // `log stream` first prints its own filter, which names the bundle too.
  if (!line.includes(process.env.RUNE_BUNDLE_ID) || line.startsWith("Filtering the log data")) return;
  logFile.write(line + "\n");
  if (/Requesting authorization/.test(line)) auth.requested ??= new Date().toISOString();
  if (/Requested authorization .*hasError: 1/.test(line)) auth.refused ??= line;
  if (/Requested authorization .*didGrant: 1|Authorization set for .* allow: YES/.test(line)) auth.granted ??= line;
  // usernoted's own record of showing the permission prompt for this bundle.
  if (/Presenting <NotificationRecord app:"com\.apple\.notificationcenter\.askpermissions"/.test(line)) auth.prompt ??= line;
  // A banner of this app's own, as usernoted presents it.
  if (/Presenting <NotificationRecord app:"/.test(line) && !/askpermissions/.test(line)) auth.delivered.push(line);
});
const tell = text => {
  if (!process.env.NOTIFY_TELL_SCRIPT) return;
  try { execFileSync(process.env.NOTIFY_TELL_SCRIPT, [text], { timeout: 10000 }); } catch (e) { log("tell-failed", { message: String(e.stderr ?? e.message).trim() }); }
};
// A graceful stop (SIGTERM, SIGINT or a "stop" file in the stage) still writes every record.
let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { stopping = true; });
const stopAsked = () => stopping || existsSync(join(stage, "stop"));

for (let i = 0; i < 100 && !existsSync(socket); i++) await delay(100);
const conn = createConnection(socket);
await new Promise((ok, fail) => { conn.once("connect", ok); conn.once("error", fail); });
const pending = new Map();
let next = 0;
createInterface({ input: conn }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* events */ } });
const rpc = (method, params = {}) => new Promise((done, fail) => {
  const id = ++next;
  const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 8000);
  pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
  conn.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const nodes = async () => flatten((await rpc("tree")).tree.accessibility);
const suffix = `local:${encodeURIComponent(effort)}:${encodeURIComponent(block)}`;
const result = { pid, bundle, expected: { host: "local", session: effort, worker: block } };
try {
  await rpc("hello");
  // The receipt for the trusted AX probe: this exact process, never one found by name.
  const receipt = { pid, binary, bundleId: process.env.RUNE_BUNDLE_ID, stage, effort, block,
    ids: [`session:local:${encodeURIComponent(effort)}`, `worker:${suffix}`, `composer:${suffix}`, `send:${suffix}`, `attach:${suffix}`] };
  writeFileSync(join(out, "pid-receipt.json"), JSON.stringify(receipt, null, 2));
  log("receipt", receipt);
  // A live window's folders start closed: open the stage's, by its own toggle, to show Worker A.
  const folder = `collapse:local:${encodeURIComponent(effort)}`;
  let n = await nodes();
  for (let i = 0; i < 200 && !n.some(x => x.key === `worker:${suffix}`); i++) {
    const toggle = n.find(x => x.key === folder);
    if (toggle?.name?.startsWith("Expand") && toggle.actions?.includes("click")) {
      const { revision } = await rpc("tree");
      await rpc("action", { revision, key: folder, action: "click", awaitFrame: true }).catch(() => {});
    }
    await delay(100);
    n = await nodes();
  }
  assert.ok(n.some(x => x.key === `worker:${suffix}`), "the staged worker is in the sidebar");
  assert.ok(!n.some(x => x.key === `composer:${suffix}`), "Worker A is not open, so its question is not on screen");
  if (frontBefore && frontBefore !== "com.apple.loginwindow") execFileSync("open", ["-b", frontBefore]);
  log("ready", { asksAfter: Number(process.env.OPERATOR_RUNNING_SECS ?? 10), focusBack: frontBefore ?? null, now: frontApp() ?? null });
  // Nothing here answers the prompt.
  const watch = setInterval(() => {
    if (result.promptAt || !auth.prompt) return;
    result.promptAt = new Date().toISOString();
    writeFileSync(join(out, "prompt-up"), result.promptAt);
    log("PROMPT", { bundleId: process.env.RUNE_BUNDLE_ID, app: appName, pid, at: result.promptAt, line: auth.prompt });
    tell(`The macOS notification permission prompt is up for "${appName}" (bundle ${process.env.RUNE_BUNDLE_ID}, PID ${pid}, ${bundle}). Nothing here clicks it. Waiting up to ${minutes} min; on Allow ${process.env.NOTIFY_FIRST_ONLY === "1" ? "the first" : "a second question follows and its"} banner should open Worker A of ${effort}.`);
  }, 1000);
  // The question arrives; Rune posts it. Then a person clicks Allow (first run) and the banner.
  const deadline = Date.now() + minutes * 60_000;
  // An early refusal is not the end: a prompt may still come. On a grant, Worker A's first question
  // is answered in its own terminal, so it asks a second one after OPERATOR_ANSWER_SECS.
  // NOTIFY_FIRST_ONLY=1 answers nothing: the first question's own banner is the one to prove and click.
  const firstOnly = process.env.NOTIFY_FIRST_ONLY === "1";
  let answered = false, sent = false;
  while (Date.now() < deadline && !stopAsked() && alive()) {
    if (auth.granted && !answered) {
      answered = true;
      result.grantedAt = new Date().toISOString();
      log("GRANTED", { line: auth.granted });
    }
    if (auth.granted && !firstOnly && !sent) {
      sent = true;
      execFileSync("rex", ["--autostart=false", "block", "send", "-b", block, "main\n"]);
      log("answered-1", { next: "Question 2 in about " + (process.env.OPERATOR_ANSWER_SECS ?? 5) + " s" });
      tell(`Notification permission granted for "${appName}". Question 2 comes in a few seconds; its banner should open Worker A of ${effort} on local.`);
    }
    n = await nodes();
    if (n.some(x => x.key === `composer:${suffix}`)) break;
    await delay(250);
  }
  clearInterval(watch);
  result.auth = auth;
  if (auth.refused) log("first-authorization-error", { line: auth.refused, conclusive: !auth.prompt && !auth.granted });
  result.banners = auth.delivered.length;
  if (stopAsked()) log("stopped", {});
  const opened = n.some(x => x.key === `composer:${suffix}`);
  const composers = n.filter(x => x.key?.startsWith("composer:")).map(x => x.key);
  result.opened = { worker: opened, composers };
  result.pass = opened && composers.length === 1;
  await rpc("snap", { path: join(out, "notify-opened.png") }).catch(() => {});
  // NOTIFY_AX: an AX reader taking a PID and keys (optional).
  if (process.env.NOTIFY_AX && opened) {
    const ids = [`worker:${suffix}`, `composer:${suffix}`, `send:${suffix}`, `attach:${suffix}`];
    let code = 0, json = "";
    try { json = execFileSync(process.env.NOTIFY_AX, [String(pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
    catch (e) { code = e.status ?? -1; json = e.stdout || JSON.stringify({ code, stderr: String(e.stderr ?? "") }); }
    writeFileSync(join(out, "ax-opened.json"), json);
    result.ax = code;
  }
  log(result.pass ? "PASS" : "NOT CLICKED OR WRONG TARGET", result.opened);
} finally {
  await rpc("quit").catch(() => { try { process.kill(pid); } catch {} });
  conn.end();
  for (let i = 0; i < 20 && alive(); i++) await delay(100);
  if (alive()) process.kill(pid);
  stream.kill();
  logFile.end();
  result.notShown = stderrText().split("\n").filter(l => l.includes("notification not shown"));
  writeFileSync(join(out, "notify-result.json"), JSON.stringify(result, null, 2));
  if (frontBefore && frontBefore !== "com.apple.loginwindow") execFileSync("open", ["-b", frontBefore]);
}
