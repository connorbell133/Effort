import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [runtime, resourcePath] = process.argv.slice(2);
assert.ok(runtime && resourcePath, "Supply the runtime executable and the installed Resources directory");
const exe = resolve(runtime);
const resources = realpathSync(resourcePath);
const entry = join(resources, "bin/rex-effort");
for (const path of ["apps/web", "apps/desktop/src", "apps/desktop/scripts/headlessEntry.mjs"]) {
  assert.ok(!existsSync(join(resources, path)), "The installed gateway cannot depend on " + path);
}
const home = mkdtempSync(join(tmpdir(), "effort-headless-"));
const state = join(home, "state");
const env = {
  HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh",
  ELECTRON_RUN_AS_NODE: "1", REX_EFFORT_HOME: join(home, "config"), REX_EFFORT_STATE: state,
};
const children = [];

function start(args, extraEnv = {}) {
  const child = spawn(exe, [entry, ...args], { cwd: home, env: { ...env, ...extraEnv }, stdio: ["ignore", "ignore", "pipe"] });
  const closed = new Promise(resolve => child.once("close", resolve));
  let stderr = "";
  let failed = false;
  child.on("error", error => { failed = true; stderr += error.message; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
  const handle = { child, closed, failed: () => failed || child.exitCode !== null || child.signalCode !== null, stderr: () => stderr };
  children.push(handle);
  return handle;
}

async function waitFor(handle, check, label) {
  const deadline = Date.now() + 10_000;
  while (!handle.failed() && Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  throw new Error(label + " did not become ready. " + handle.stderr());
}

try {
  const help = execFileSync(exe, [entry, "--help"], { cwd: home, env, encoding: "utf8", timeout: 10_000 });
  assert.match(help, /^usage: rex-effort /mi, "The packaged CLI must load its command inventory");
  if (process.platform !== "darwin") {
    for (const mode of ["--install", "--uninstall"]) {
      assert.throws(() => execFileSync(exe, [entry, "serve", "--http", mode], { cwd: home, env, stdio: "pipe" }), /macOS/);
    }
  }
  const password = execFileSync(exe, [entry, "serve", "--password", "show"], {
    cwd: home, env, encoding: "utf8", timeout: 10_000,
  }).trim();
  assert.ok(/^[\w-]{32}$/.test(password), "The installed CLI must print a generated bridge password");

  const dictationModule = execFileSync(exe, ["--input-type=module", "-e", 'console.log(import.meta.resolve("transcribe-cpp"))'], {
    cwd: resources, env, encoding: "utf8", timeout: 10_000,
  }).trim();
  assert.ok(fileURLToPath(dictationModule).startsWith(resources + sep), "The installed bridge must resolve its optional dictation module");

  // Own the daemon explicitly so this smoke can stop it even if bridge startup fails.
  const daemon = start(["serve", "--daemon"]);
  await waitFor(daemon, () => existsSync(join(state, "serve.sock")), "Packaged daemon");
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const bridge = start(["serve", "--http"], { REX_EFFORT_HTTP_PORT: String(port) });
  const response = await waitFor(bridge, async () => {
    try {
      return await fetch("http://127.0.0.1:" + port + "/bridge/info", {
        headers: { Authorization: "Bearer " + password }, signal: AbortSignal.timeout(2000),
      });
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
    }
  }, "Installed HTTP bridge");
  assert.equal(response.status, 200);
  const info = await response.json();
  assert.equal(info.auth, true);
  assert.match(info.artifactVersion, /^\d+\.\d+\.\d+/, "The CLI must serve through the installed gateway package");
  assert.ok(info.methods.includes("board"), "The packaged bridge must honor the generated password");
  console.log("Packaged CLI showed its password and served authenticated bridge info on loopback.");
} finally {
  for (const { child, closed } of children.reverse()) {
    child.kill();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    await closed;
    clearTimeout(timeout);
  }
  rmSync(home, { recursive: true, force: true });
}
