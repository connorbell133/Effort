#!/usr/bin/env node
// Live Rex check for engine isolation (EFT-202). Run it on a Mac with Rex open and an effort in it, after installing
// packages/client-ts, packages/ui and apps/desktop with pnpm 10 and building the desktop and gateway:
//
//   node apps/desktop/scripts/live-rex-check.mjs --effort NAME
//
// It opens the desktop app under Playwright, stops the engine and keeps it down, then saves a setting, sends a burst
// and reads a block's screen from the desktop and from the browser (the desktop's HTTP bridge and a standalone
// gateway). Each must fail cleanly, with no private engine helper, `rex capture` or `rex events` process. It then lets
// the engine start again and checks that the Board reloads, that nothing from the down window ran, and that the same
// setting saves and a burst check passes. See docs/reference/app.md (Live Rex check) for what it needs and reports.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import {
  downFindings, engineWrapper, forbiddenProcesses, isBusy, isHelper, judgeRefusal, openEffortApps, parseArgs, parseInvocations, rexShim,
  watchDesktop,
} from "./live-rex-check-support.mjs";

const HELP = `Usage: node apps/desktop/scripts/live-rex-check.mjs [options]

  --effort NAME       the effort to act on (default: the first live effort the desktop lists)
  --block ID          the block whose screen to read (default: the effort's orchestrator)
  --app PATH          an installed Effort.app (default: this checkout's build, from pnpm --dir apps/desktop build)
  --gateway PATH      a standalone gateway to check too (default: this checkout's, when built)
  --no-gateway        skip the standalone gateway
  --down-seconds N    how long the engine stays down (default 10, at least 6)
  --launch            after the engine is back, really start one burst from the desktop and one from the browser
  --out DIR           where the report and screenshot go (default: ./live-rex-check-<time>)

Quit the Effort app, and any desktop run from a checkout, first. The check's own desktop is called Electron in the
app switcher: quitting it during the run fails the run. Its output is in desktop.log. Exit code 0: every check passed.
1: a check failed, or the check's desktop closed before the check closed it. 2: inconclusive (something else started
the engine while it was meant to be down, or the setup was not usable).`;

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const desktopDir = join(repo, "apps/desktop");
const stateDir = (process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort").replace(/^~(?=\/|$)/, homedir());
const effortHome = (process.env.REX_EFFORT_HOME || "~/.rex-effort").replace(/^~(?=\/|$)/, homedir());
const socketPath = join(stateDir, "serve.sock");
const launchdLabel = "com.rex-effort.serve";
const launchdPlist = join(homedir(), "Library/LaunchAgents", launchdLabel + ".plist");

const sleep = ms => new Promise(done => setTimeout(done, ms));
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

class Inconclusive extends Error {}

/** The owner's ping over the private socket, or null when nothing answers. */
function ping(timeoutMs = 1500) {
  return new Promise(done => {
    const socket = createConnection(socketPath);
    let buffer = "";
    const finish = value => { clearTimeout(timer); socket.destroy(); done(value); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("error", () => finish(null));
    socket.on("connect", () => socket.write(JSON.stringify({ id: "live-check", op: "ping" }) + "\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      for (const line of buffer.split("\n").slice(0, -1)) {
        try {
          const reply = JSON.parse(line);
          if (reply.id === "live-check") return finish(reply.result ?? null);
        } catch {}
      }
    });
  });
}

async function waitFor(what, check, timeoutMs, everyMs = 250) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw Error(`Timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/**
 * Retry while the engine answers that it is busy: its worker pools are small (four configuration commands at once), and
 * a live session's agents can fill them. Only a running engine says this, so a down-window refusal is never retried.
 */
async function whenNotBusy(run, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try { return await run(); } catch (error) {
      if (!isBusy(error) || Date.now() > until) throw error;
      await sleep(2000);
    }
  }
}

async function settle(promise, timeoutMs = 75_000) {
  let timer;
  const timeout = new Promise(done => { timer = setTimeout(() => done({ timedOut: true }), timeoutMs); });
  try {
    return await Promise.race([promise.then(value => ({ value }), error => ({ error: String(error?.message ?? error) })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };

/**
 * SIGTERM, then SIGKILL if the process is still there after 12 s. An engine with idle workflow workers removes its
 * socket on SIGTERM but can stay alive holding serve.lock, and then no engine can start until it is gone.
 */
async function stopEngine(pid) {
  try { process.kill(pid, "SIGTERM"); } catch { return "gone"; }
  const until = Date.now() + 12_000;
  while (Date.now() < until) {
    if (!alive(pid)) return "exited";
    await sleep(250);
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
  await waitFor(`pid ${pid} to exit`, async () => !alive(pid), 5_000).catch(() => {});
  return "killed";
}

const commandOf = pid => spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
const processList = () => spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 32 << 20 }).stdout;
const readLog = file => existsSync(file) ? parseInvocations(readFileSync(file, "utf8")) : [];

function findRex() {
  const shell = process.env.SHELL || "/bin/zsh";
  const found = spawnSync(shell, ["-ilc", "command -v rex"], { encoding: "utf8", timeout: 10_000 }).stdout?.trim().split("\n").pop();
  if (found && found.startsWith("/")) return found;
  const server = join(homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
  return existsSync(server) ? server : null;
}

function bridgePassword() {
  if (process.env.REX_EFFORT_BRIDGE_PASSWORD?.trim()) return process.env.REX_EFFORT_BRIDGE_PASSWORD.trim();
  try { return readFileSync(join(effortHome, "bridge-password"), "utf8").trim() || null; } catch { return null; }
}

/** One browser surface: the requests the web renderer's HTTP bridge makes (packages/ui/src/lib/httpBridge.ts). */
function browserSurface(name, base, password) {
  return {
    name,
    call: (method, args, timeoutMs = 45_000) => whenNotBusy(async () => {
      const res = await fetch(`${base}/bridge/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(password ? { authorization: `Bearer ${password}` } : {}) },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const out = await res.json().catch(() => null);
      if (!res.ok) throw Error(out?.error ?? `HTTP ${res.status}`);
      return out;
    }),
  };
}

/** The desktop's preload API. Once its process has exited, every call fails with "the desktop closed", never a refusal. */
function desktopSurface(page, gone) {
  return {
    name: "desktop",
    call: (method, args) => whenNotBusy(async () => {
      if (gone()) throw Error(gone());
      try {
        return await page.evaluate(([name, values]) => window.rexEffort[name](...values), [method, args]);
      } catch (error) {
        throw gone() ? Error(`${gone()}: ${error?.message ?? error}`) : error;
      }
    }),
  };
}

function appLayout(app) {
  if (app) {
    const executable = join(app, "Contents/MacOS/Effort");
    const entry = join(app, "Contents/Resources/bin/rex-effort-engine");
    if (!existsSync(executable) || !existsSync(entry)) throw Error(`${app} is not an Effort.app (no ${executable} or ${entry})`);
    return { executable, args: [], entry };
  }
  if (!existsSync(join(desktopDir, "out/main/index.js")))
    throw Error("Build the desktop first: pnpm --dir apps/desktop install --frozen-lockfile && pnpm --dir apps/desktop build");
  const executable = createRequire(join(desktopDir, "package.json"))("electron");
  return { executable, args: [desktopDir], entry: join(repo, "bin/rex-effort-engine") };
}

function gatewayCommand(option) {
  if (option === false) return null;
  const path = option ?? join(repo, "packages/gateway/bin/rex-effort-gateway.mjs");
  if (option === undefined && !existsSync(join(repo, "packages/gateway/dist/standalone.js"))) return null;
  if (!existsSync(path)) throw Error(`No gateway at ${path}`);
  return /\.(mjs|cjs|js)$/.test(path) ? [process.execPath, path] : [path];
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return console.log(HELP), 0;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve(options.out ?? `live-rex-check-${stamp}`);
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "live-rex-check-"));
  const report = { started: new Date().toISOString(), checks: [], notes: [], down: {}, up: {} };
  const check = (name, ok, detail) => {
    report.checks.push({ name, ok, detail });
    log(ok ? "PASS" : "FAIL", name, detail ? "· " + detail : "");
  };
  const note = text => { report.notes.push(text); log("NOTE", text); };

  // Preflight: nothing else may start the engine while it is meant to be down.
  const others = openEffortApps(processList());
  if (others.length) throw new Inconclusive("Quit the Effort app and any desktop run from a checkout (electron-vite preview or dev) first, "
    + "then run this again. Quit them before the run, not during it: the check's own desktop is also called Electron.\n" + others.join("\n"));
  const layout = appLayout(options.app);
  const realRex = findRex();
  if (!realRex) throw new Inconclusive("No Rex CLI found on your login shell's PATH. Open Rex and try again.");
  let launchdWasLoaded = false;
  if (process.platform === "darwin" && existsSync(launchdPlist)) {
    const uid = userInfo().uid;
    launchdWasLoaded = spawnSync("launchctl", ["print", `gui/${uid}/${launchdLabel}`]).status === 0;
    if (launchdWasLoaded) {
      note(`Unloading the ${launchdLabel} launch agent for the check; it is loaded again at the end.`);
      execFileSync("launchctl", ["bootout", `gui/${uid}/${launchdLabel}`]);
    }
  }

  const shimDir = join(work, "shim");
  mkdirSync(shimDir);
  const engineLog = join(work, "engine-calls.log");
  const rexLog = join(work, "rex-calls.log");
  const downFlag = join(work, "engine-down");
  const wrapper = join(work, "rex-effort-engine");
  writeFileSync(wrapper, engineWrapper({ log: engineLog, down: downFlag, runtime: layout.executable, entry: layout.entry, electron: true, shimDir }), { mode: 0o755 });
  writeFileSync(join(shimDir, "rex"), rexShim({ log: rexLog, realRex }), { mode: 0o755 });

  let app, appProcess, gateway, lockHolder, desktopWatch;
  let ownerPid;
  let overrideSet = false; // the check gave the effort its own nudge_after, which it must take away again
  let restoreSetting;
  try {
    const before = await ping();
    report.ownerBefore = before ? { pid: before.pid, implementation: before.implementation } : null;
    if (!before) {
      // An owner that lost its socket still holds serve.lock, and then nothing can start: say so instead of timing out.
      const probe = spawnSync("/usr/bin/perl", ["-e", 'open(my $f,">>",$ARGV[0]) or exit 1; flock($f,6) or exit 42; exit 0', join(stateDir, "serve.lock")]);
      if (probe.status === 42) {
        const holders = spawnSync("lsof", ["-t", join(stateDir, "serve.lock")], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
        throw new Inconclusive("An engine holds serve.lock but serves no socket, so no engine can start: "
          + (holders.map(pid => `${pid} ${commandOf(pid)}`).join("; ") || "holder unknown") + ". Stop it (kill PID) and run again.");
      }
    }
    log(before ? `Engine running (pid ${before.pid})` : "No engine running; the desktop will start one");

    const desktopPort = await freePort();
    const env = { ...process.env, PATH: `${shimDir}:${process.env.PATH}`, REX_EFFORT_ENGINE_EXECUTABLE: wrapper,
      REX_EFFORT_HTTP_PORT: String(desktopPort), REX_EFFORT_USER_DATA: join(work, "app-data") };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.REX_BLOCK;
    delete env.REX_SESSION;
    log("Opening the desktop app. It shows as Electron in the app switcher and the Dock: leave it open until the check ends.");
    app = await _electron.launch({ executablePath: layout.executable, args: [...layout.args, ...(process.platform === "linux" ? ["--disable-gpu"] : [])], env });
    appProcess = app.process();
    report.desktop = { pid: appProcess.pid, log: join(out, "desktop.log") };
    desktopWatch = watchDesktop(appProcess, report.desktop.log);
    const gone = desktopWatch.gone;
    // Anything that waits on the desktop stops when it is gone, with why, instead of timing out later.
    const whileOpen = promise => Promise.race([promise, desktopWatch.exited.then(() => { throw Error(gone()); })]);
    const desktopPid = await app.evaluate(() => process.pid);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.rexEffort, null, { timeout: 30_000 });
    const desktop = desktopSurface(page, gone);
    restoreSetting = () => desktop.call("configUnset", [report.effort, "nudge_after"]);
    const owner = await waitFor("the engine to answer", ping, 60_000);
    ownerPid = owner.pid;
    report.ownerUp = { pid: owner.pid, implementation: owner.implementation, link: owner.link };
    if (!owner.link) note("The engine's Rex link is down: is Rex open?");

    const portfolio = await waitFor("the desktop portfolio", () => desktop.call("portfolio", []).catch(() => null), 60_000, 1000);
    const effort = options.effort ?? portfolio.find(row => row.effort && row.live && row.host === "local")?.name;
    if (!effort) throw new Inconclusive("No live effort found. Pass --effort NAME.");
    const board = await waitFor(`the ${effort} Board`, () => desktop.call("board", [effort]).catch(() => null), 60_000, 1000);
    const block = options.block ?? board.orchestrator ?? board.blocks?.[0]?.id;
    report.effort = effort;
    report.block = block ?? null;
    log(`Using effort ${effort}${block ? `, block ${block}` : ""}`);

    const password = bridgePassword();
    const browsers = [browserSurface("browser via the desktop bridge", `http://127.0.0.1:${desktopPort}`, password)];
    const gatewayCmd = gatewayCommand(options.gateway);
    if (gatewayCmd) {
      const port = await freePort();
      const gatewayEnv = { ...process.env };
      delete gatewayEnv.REX_EFFORT_ENGINE_EXECUTABLE; // attach only: the gateway must not start an engine
      gateway = spawn(gatewayCmd[0], [...gatewayCmd.slice(1), "--socket", socketPath, "--port", String(port)], { env: gatewayEnv, stdio: ["ignore", "ignore", "pipe"] });
      let gatewayErr = "";
      gateway.stderr.on("data", chunk => { gatewayErr += chunk; });
      const base = `http://127.0.0.1:${port}`;
      await waitFor("the gateway", () => fetch(`${base}/bridge/info`).then(r => r.ok, () => false), 20_000)
        .catch(error => { throw Error(`${error.message}: ${gatewayErr.trim()}`); });
      browsers.push(browserSurface("browser via the gateway", base, password));
    } else note("No standalone gateway checked (build it with pnpm --dir apps/desktop build:gateway, or pass --gateway PATH).");
    const surfaces = [desktop, ...browsers];

    // Baseline with the engine up: reads work, and the setting the check saves later.
    const rows = await desktop.call("settings", [effort]);
    const setting = rows.find(row => row.key === "nudge_after") ?? null;
    const settingValue = setting && setting.value !== null && setting.value !== undefined ? String(setting.value) : "3";
    report.setting = { key: "nudge_after", value: setting?.value ?? null, source: setting?.source ?? null };
    const screenWorks = {};
    for (const surface of surfaces) {
      const read = await settle(surface.call("board", [effort]));
      check(`${surface.name}: Board reads with the engine up`, !!read.value, read.error);
      if (block) {
        // The same screen read must work with the engine up, so a refusal later is the engine's and not bad input.
        const screen = await settle(surface.call("capture", [block]));
        screenWorks[surface.name] = !screen.error && !screen.timedOut;
        check(`${surface.name}: reading a block's screen works with the engine up`, screenWorks[surface.name], screen.error ?? (screen.timedOut ? "timed out" : ""));
      }
    }

    // Down: hold the engine down, stop the owner, and watch what the desktop does. Agents' `rex-effort` calls and hooks
    // start an owner on demand, so the check takes serve.lock itself: a blocking flock queued behind the owner gets the
    // lock when it exits, ahead of the 100 ms retries of any other starter, and no owner can start until it lets go.
    writeFileSync(downFlag, "");
    lockHolder = spawn("/usr/bin/perl", ["-e", 'open(my $f,">>",$ARGV[0]) or die $!; flock($f,2) or die $!; $|=1; print "locked\\n"; <STDIN>;', join(stateDir, "serve.lock")], { stdio: ["pipe", "pipe", "inherit"] });
    const locked = new Promise((done, fail) => {
      lockHolder.stdout.once("data", () => done());
      lockHolder.once("exit", code => fail(Error(`could not take serve.lock (exit ${code})`)));
    });
    const engineMark = readLog(engineLog).length;
    const rexMark = readLog(rexLog).length;
    log(`Stopping the engine (pid ${ownerPid})`);
    const stopped = await stopEngine(ownerPid);
    if (stopped === "killed") note(`The engine (pid ${ownerPid}) removed its socket on SIGTERM but did not exit, so the check sent SIGKILL. That is an engine shutdown bug, not part of this check.`);
    const lockResult = await settle(locked, 15_000);
    if (lockResult.error || lockResult.timedOut) throw new Inconclusive("The check could not take serve.lock after stopping the engine: " + (lockResult.error ?? "timed out"));
    await waitFor("the engine to stop", async () => !(await ping(500)), 15_000);
    const downAt = Date.now();
    const processes = [];
    const restarts = [];
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        processes.push(...forbiddenProcesses(processList(), [desktopPid, gateway?.pid].filter(Boolean)));
        const back = await ping(400);
        if (back && !restarts.some(r => r.pid === back.pid)) restarts.push({ pid: back.pid, command: commandOf(back.pid) });
        await sleep(400);
      }
    })();
    await sleep(4000); // past the desktop's 2 s restart wait and its 3 s first-read grace

    const requestIds = {};
    // Never send a down-window burst to a live engine: it would really start.
    const stillDown = async () => {
      const back = await ping(400);
      if (back) throw new Inconclusive(`An engine (pid ${back.pid}, ${commandOf(back.pid)}) answered while the check held it down; nothing more was sent.`);
    };
    for (const surface of surfaces) {
      await stillDown();
      const key = surface.name.replace(/\W+/g, "-");
      requestIds[surface.name] = `live-check-${stamp}-${key}`.toLowerCase().slice(0, 120);
      const saved = await settle(surface.call("configSet", [effort, "nudge_after", settingValue]));
      if (!saved.error && setting?.source !== "effort") overrideSet = true;
      const savedJudged = judgeRefusal("setting", saved);
      check(`${surface.name}: saving a setting fails cleanly`, savedJudged.ok, savedJudged.why);
      await stillDown();
      const burst = await settle(surface.call("burst", [effort, {
        requestId: requestIds[surface.name], name: `live-check-${key}`.slice(0, 40), task: "live-rex-check: the engine is down, so this burst must not start.",
      }]));
      const burstJudged = judgeRefusal("burst", burst);
      check(`${surface.name}: sending a burst fails cleanly`, burstJudged.ok, burstJudged.why);
      if (block) {
        const screen = await settle(surface.call("capture", [block]));
        const judged = judgeRefusal("capture", screen);
        const baseline = screenWorks[surface.name];
        check(`${surface.name}: reading a block's screen fails cleanly`, baseline && judged.ok,
          baseline ? judged.why : "not judged: the same read failed with the engine up");
      }
      const boardDown = await settle(surface.call("board", [effort]), 15_000);
      report.down[surface.name] = { board: boardDown.error ? { error: boardDown.error } : boardDown.timedOut ? "timed out" : boardDown.value ? "a Board" : "no Board" };
    }

    if (block) {
      // Bounded: a screenshot can wait for a window that does not paint (a sleeping display), and the engine is held down.
      const view = await settle((async () => {
        await page.evaluate(([e, b]) => { window.location.hash = `/local/${encodeURIComponent(e)}/${encodeURIComponent(b)}`; }, [effort, block]);
        await sleep(2500);
        const text = await page.evaluate(() => document.body.innerText);
        await page.screenshot({ path: join(out, "desktop-engine-down.png"), timeout: 10_000 }).catch(() => {});
        return /connected Effort engine|engine is not available|engine.{0,20}(stopped|not running|unavailable)/i.test(text);
      })(), 20_000);
      report.down.engineMessageShown = view.value ?? null;
      note(view.value === undefined ? `Could not read the desktop block view: ${view.error ?? "timed out"}.`
        : `Desktop block view ${view.value ? "shows" : "does not show"} an engine-required message; see desktop-engine-down.png.`);
    }
    const remaining = options.downSeconds * 1000 - (Date.now() - downAt);
    if (remaining > 0) await sleep(remaining);
    watching = false;
    await watcher;
    const downEngine = readLog(engineLog).slice(engineMark);
    const downRex = readLog(rexLog).slice(rexMark);
    report.down.seconds = Math.round((Date.now() - downAt) / 1000);
    report.down.relayAttempts = downEngine.filter(call => !isHelper(call)).length;
    report.down.rexCalls = downRex.filter(call => call.ppid === desktopPid).map(call => call.args);
    report.down.restarts = restarts;
    const elsewhere = [...new Map(processes.filter(row => !row.ours).map(row => [row.pid, row])).values()];
    report.down.otherClients = elsewhere;
    for (const row of elsewhere)
      note(`Not the check's: ${row.command} (from ${row.ancestry.join(" < ") || row.ppid}). An older client is still running; stop it to keep it out of the next run.`);
    const findings = downFindings({ engineCalls: downEngine, rexCalls: downRex, processes, desktopPid });
    check("no private helper, rex capture or rex events while the engine was down", findings.length === 0, findings.join("; "));
    check("the desktop stayed open while the engine was down", !gone(), gone() ?? "");
    if (restarts.length) throw new Inconclusive("Something else started the engine while it was meant to be down: "
      + restarts.map(r => `${r.pid} ${r.command}`).join("; ") + ". Quit other Effort clients and run again.");

    // Up: let the desktop's reconnect start the engine, and check the Board reloads. Another waiting starter may win.
    rmSync(downFlag);
    lockHolder.stdin.end();
    const upMark = readLog(engineLog).length;
    const upAt = Date.now();
    if (gone()) throw Error(`${gone()}, so nothing can start the engine again. The after-restart checks did not run.`);
    const again = await whileOpen(waitFor("the engine to start again", ping, 30_000));
    ownerPid = again.pid;
    const reloaded = await settle(whileOpen(waitFor("the desktop Board", () => desktop.call("board", [effort]).catch(() => null), 30_000, 500)), 35_000);
    check("desktop Board reloads after the engine starts", !!reloaded.value, reloaded.error ?? (reloaded.timedOut ? "timed out" : ""));
    report.up.reloadMs = Date.now() - upAt;
    report.up.ownerPid = again.pid;
    await page.screenshot({ path: join(out, "desktop-engine-up.png"), timeout: 10_000 }).catch(() => {});
    for (const browser of browsers) {
      const read = await settle(waitFor(`${browser.name} Board`, () => browser.call("board", [effort]).catch(() => null), 30_000, 500), 35_000);
      check(`${browser.name}: Board reloads after the engine starts`, !!read.value, read.error ?? (read.timedOut ? "timed out" : ""));
    }

    // Nothing sent while down ran, and the setting is as it was.
    for (const surface of surfaces) {
      const lookup = await settle(desktop.call("operationLookup", [effort, requestIds[surface.name]]));
      check(`${surface.name}: the down-window burst never ran`, !lookup.error && !lookup.timedOut && lookup.value === null,
        lookup.error ?? (lookup.value ? JSON.stringify(lookup.value).slice(0, 200) : ""));
    }
    const afterRows = await desktop.call("settings", [effort]);
    const after = afterRows.find(row => row.key === "nudge_after") ?? null;
    check("the setting is unchanged by the down window", JSON.stringify([after?.value, after?.source]) === JSON.stringify([setting?.value, setting?.source]),
      `before ${JSON.stringify(report.setting)}, after ${JSON.stringify({ value: after?.value, source: after?.source })}`);

    // With the engine back, the same setting saves and a burst check passes from every surface.
    for (const surface of surfaces) {
      const saved = await settle(surface.call("configSet", [effort, "nudge_after", settingValue]), 75_000);
      if (!saved.error && setting?.source !== "effort") overrideSet = true;
      check(`${surface.name}: saving the same setting works with the engine up`, !saved.error && !saved.timedOut, saved.error);
      const checked = await settle(surface.call("burstCheck", [effort, {}]));
      check(`${surface.name}: burst check works with the engine up`, !!checked.value, checked.error ?? (checked.timedOut ? "timed out" : ""));
    }
    if (overrideSet) {
      await restoreSetting();
      overrideSet = false;
    }

    if (options.launch) {
      for (const surface of [desktop, browsers[0]]) {
        const launched = await settle(surface.call("burst", [effort, { requestId: randomUUID(), task: "live-rex-check: say hello, then run rex-effort done hello." }]), 120_000);
        const phase = launched.value?.phase;
        check(`${surface.name}: a real burst starts`, ["started", "queued", "starting"].includes(phase), launched.error ?? JSON.stringify(launched.value ?? null).slice(0, 200));
        if (launched.value?.name) note(`${surface.name} started burst ${launched.value.name}; close it when you are done.`);
      }
    }
    const upHelpers = readLog(engineLog).slice(upMark).filter(isHelper);
    check("no private helper with the engine up", upHelpers.length === 0, upHelpers.map(call => call.args).join("; "));
    check("the desktop stayed open until the check closed it", !gone(), gone() ?? "");
  } catch (error) {
    // A desktop that closed by itself is a failed check, whatever stopped the run; say so in the report too.
    if (desktopWatch?.gone() && !report.checks.some(entry => !entry.ok && entry.detail === desktopWatch.gone()))
      check("the desktop stayed open until the check closed it", false, desktopWatch.gone());
    // Whatever stopped the run after that (an engine that did not come back, a timeout) follows from it: a failure.
    throw desktopWatch?.gone() && error instanceof Inconclusive ? Error(`${error.message} (${desktopWatch.gone()})`) : error;
  } finally {
    report.finished = new Date().toISOString();
    if (desktopWatch) report.desktop.exit = desktopWatch.state.exit;
    report.engineCalls = readLog(engineLog);
    report.rexCalls = readLog(rexLog);
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    rmSync(downFlag, { force: true });
    if (lockHolder && lockHolder.exitCode === null) {
      lockHolder.stdin.end();
      await waitFor("an engine to start again", ping, 20_000).catch(() => {});
    }
    if (overrideSet) {
      // A run that stopped early still takes away the override it made, while the engine and desktop are up.
      const restored = await settle(Promise.resolve().then(restoreSetting), 15_000);
      if (restored.error || restored.timedOut)
        console.error(`Remove the check's setting by hand: rex-effort -e ${report.effort} config unset nudge_after`);
    }
    gateway?.kill();
    if (app) {
      if (desktopWatch) desktopWatch.state.closing = true;
      // The engine the desktop started holds the app's output pipes, so close can wait for it: do not let it.
      const closed = await settle(app.close(), 10_000);
      if (closed.timedOut) appProcess?.kill("SIGKILL");
      if (desktopWatch) {
        await settle(desktopWatch.exited, 5_000);
        report.desktop.exit = desktopWatch.state.exit;
        writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
      }
    }
    // Stop the engine this check's desktop started (it shares the desktop's output pipes). Leave any other owner alone.
    const last = await ping(500);
    if (last?.pid && commandOf(last.pid).includes(layout.executable)) {
      if (await stopEngine(last.pid) === "killed")
        console.error(`The check's engine (pid ${last.pid}) did not exit on SIGTERM and was killed.`);
    }
    if (launchdWasLoaded) {
      const loaded = spawnSync("launchctl", ["bootstrap", `gui/${userInfo().uid}`, launchdPlist]);
      if (loaded.status !== 0) console.error(`Load the launch agent again: launchctl bootstrap gui/${userInfo().uid} ${launchdPlist}`);
    }
    rmSync(work, { recursive: true, force: true });
  }
  const failed = report.checks.filter(entry => !entry.ok);
  log(`${report.checks.length - failed.length}/${report.checks.length} checks passed. Report: ${join(out, "report.json")}`);
  log("Open Effort as usual; it starts the engine if none is running.");
  return failed.length ? 1 : 0;
}

main().then(code => process.exit(code), error => {
  console.error(error instanceof Inconclusive ? "INCONCLUSIVE " + error.message : error?.stack ?? error);
  process.exit(error instanceof Inconclusive ? 2 : 1);
});
