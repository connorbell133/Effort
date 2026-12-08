// Run against a new private Rex server. The terminal runs sleep, and the app uses its own Electron runtime.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";

const dir = await mkdtemp("/tmp/rex-ts-e2e-"),
  appDir = fileURLToPath(new URL("../", import.meta.url));
const realRex = execFileSync("/usr/bin/which", ["rex"], { encoding: "utf8" }).trim();
const bin = join(dir, "bin"),
  home = join(dir, "config"),
  endpoint = "unix://" + join(dir, "rex.sock");
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
assert.notEqual(port, 5199);
const env = {
  ...process.env,
  HOME: dir,
  PATH: bin,
  SHELL: "/usr/bin/true",
  REX_EFFORT_HOME: home,
  REX_EFFORT_STATE: dir,
  REX_EFFORT_USER_DATA: join(dir, "app"),
  REX_EFFORT_HTTP_PORT: String(port),
  REX_TEST_BIN: realRex,
  REX_TEST_SERVER: endpoint,
};
for (const k of [
  "REX_BLOCK",
  "REX_SESSION",
  "REX_EFFORT_READ_SOCKET",
  "ELECTRON_RENDERER_URL",
  "ELECTRON_RUN_AS_NODE",
  "LINEAR_API_KEY",
])
  delete env[k];
const rex = (...args) =>
  JSON.parse(
    execFileSync(realRex, ["-S", endpoint, "--autostart=false", ...args.slice(0, 2), "--json", ...args.slice(2)], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
const cmd = (...args) =>
  execFileSync(process.execPath, [join(appDir, "../bin/rex-effort"), ...args], {
    encoding: "utf8",
    env,
    timeout: 20000,
  });
async function until(fn) {
  let error;
  for (let i = 0; i < 80; i++) {
    try {
      return await fn();
    } catch (e) {
      error = e;
      await delay(125);
    }
  }
  throw error;
}
let server, daemon, ended;
try {
  await mkdir(bin);
  await mkdir(join(home, "efforts"), { recursive: true });
  await writeFile(join(dir, "rex.lua"), "");
  await writeFile(
    join(bin, "rex"),
    `#!/bin/sh
if [ "$1" = do ] && [ -n "$REX_TEST_REFERENCE_SID" ]; then shift; set -- do -s "$REX_TEST_REFERENCE_SID" "$@"; fi
if [ "$1" = block ] && [ "$2" = call ] && [ "$6" = "$REX_TEST_WORKER" ] && [ "$7" = program_status ] && [ -e "$HOME/switched" ]; then
  echo '{"records":[{"app":"opencode","state":"idle"}]}'
  exit 0
fi
exec "$REX_TEST_BIN" -S "$REX_TEST_SERVER" --autostart=false "$@"
`,
    { mode: 0o700 },
  );
  for (const k of ["git", "mkfifo", "cat", "sh", "env"])
    await symlink(execFileSync("/usr/bin/which", [k], { encoding: "utf8" }).trim(), join(bin, k));
  server = spawn(
    realRex,
    [
      "server",
      "run",
      "--listen",
      endpoint,
      "--state-dir",
      join(dir, "rex-state"),
      "--restore=false",
      "--no-fs",
      "--config",
      join(dir, "rex.lua"),
    ],
    { env: { ...env, PATH: "/usr/bin:/bin" }, stdio: "ignore" },
  );
  ended = once(server, "exit");
  await until(async () => {
    await access(join(dir, "rex.sock"));
    assert.deepEqual(rex("session", "list").sessions, []);
  });
  const made = rex(
    "session",
    "new",
    "Runtime",
    "--window",
    "Shell",
    "-c",
    dir,
    "--shell",
    "none",
    "--",
    "/bin/sh",
    "-c",
    "echo runtime-proof; exec /bin/sleep 120",
  );
  const sid = made.session_id,
    bid =
      made.block_ids?.[0] || made.block_id || rex("session", "inspect", sid).windows[0].layers[0].blocks[0].block_id;
  assert.match(sid, /^session:/);
  assert.match(bid, /^block:/);
  await writeFile(
    join(home, "efforts", "Runtime.json"),
    JSON.stringify({ session: "Runtime", auto_detach: false, notify_orchestrator: false, tickets_dir: dir }),
  );
  // An optional reference interpreter is used for parity only. It stays off the runtime's PATH.
  const reference = process.argv[2];
  function compare(name, sessionId, sub) {
    const args = ["-e", name, sub, ...(sub === "config" ? [] : ["--json"])];
    const old = JSON.parse(
      execFileSync(reference, ["-m", "rex_effort.cli", ...args], {
        cwd: join(appDir, ".."),
        env: { ...env, REX_SESSION: sessionId, REX_TEST_REFERENCE_SID: sessionId, PYTHONDONTWRITEBYTECODE: "1" },
        encoding: "utf8",
      }),
    );
    const current = JSON.parse(cmd(...args));
    // Snapshots and the PR cache carry independent clocks.
    const stable = (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).filter(([key]) => !["at", "age_s", "age", "polled_at", "prs_at"].includes(key)),
          )
        : value;
    assert.deepEqual(
      JSON.parse(JSON.stringify(current, stable)),
      JSON.parse(JSON.stringify(old, stable)),
      name + " " + sub,
    );
  }
  if (reference) {
    for (const sub of ["config", "profiles", "settings", "board", "portfolio", "archived", "doctor", "note"])
      compare("Runtime", sid, sub);
    console.log("The CLI matched the Python reference for eight read commands against the private session.");
  }
  for (let launch = 1; launch <= 2; launch++) {
    const app = await _electron.launch({ args: [appDir], env });
    try {
      const page = await app.firstWindow();
      await until(async () => {
        const board = await page.evaluate(() => window.rexEffort.board("Runtime"));
        assert(board?.blocks.some((b) => b.id === bid));
        assert.match(await page.evaluate((id) => window.rexEffort.capture(id), bid), /runtime-proof/);
        const lock = await readFile(join(dir, "Runtime", "engine.lock"), "utf8");
        assert.match(lock, /^serve \d+/);
        const pid = Number(lock.split(" ")[1]);
        if (daemon) assert.equal(pid, daemon);
        else daemon = pid;
      });
    } finally {
      await app.close();
    }
    process.kill(daemon, 0);
    assert(JSON.parse(cmd("-e", "Runtime", "board", "--json")).blocks.some((b) => b.id === bid));
    console.log("Launch " + launch + " read the terminal and board. Engine " + daemon + " stayed up after quit.");
  }
  assert.equal(JSON.parse(cmd("-e", "Runtime", "note", "offline writer", "--json"))[0].text, "offline writer");
  // Exercise writes only in disposable Rex sessions. The stub tolerates harness prompt arguments.
  const stub = join(dir, "stub-harness");
  await writeFile(stub, '#!/bin/sh\nprintf "stub harness ready\\n"\nexec /bin/sleep 120\n', { mode: 0o700 });
  assert.equal(JSON.parse(cmd("new", "WriteTest", "--agent", stub, "--repo", dir, "--json")).session, "WriteTest");
  const effort = (...args) => cmd("-e", "WriteTest", ...args);
  effort("config", "set", "auto_detach", "false");
  effort("config", "set", "notify_orchestrator", "false");
  const launched = effort("burst", "test task", "--name", "worker", "--dir", dir, "--agent", stub).trim();
  const worker = launched.split(" ").at(-1);
  assert.match(worker, /^block:/);
  assert.match(effort("hold", worker, "test-file"), /test-file/);
  assert.match(effort("holds"), /test-file/);
  assert.match(effort("release", worker), /nothing declared/);
  assert.match(effort("capture", worker), /stub harness ready/);
  assert.match(effort("place"), /worker/);
  const scopedEnv = { ...env, REX_BLOCK: worker };
  execFileSync(process.execPath, [join(appDir, "../bin/rex-effort"), "-e", "WriteTest", "transcript"], {
    env: scopedEnv,
    input: JSON.stringify({ session_id: "thread-test", transcript_path: join(dir, "thread.jsonl") }),
  });
  assert.equal(
    JSON.parse(await readFile(join(dir, "WriteTest", "state.json"), "utf8")).transcripts[worker].session_id,
    "thread-test",
  );
  execFileSync(process.execPath, [join(appDir, "../bin/rex-effort"), "-e", "WriteTest", "done", "sample report"], {
    env: scopedEnv,
  });
  const writeSid = rex("session", "list").sessions.find((s) => s.label === "WriteTest").session_id;
  if (reference) compare("WriteTest", writeSid, "board");
  assert.match(effort("handoff", "--json"), /sample report|worker/);
  // The replacement shell stands in for a program-status-reporting harness.
  const replacement = join(dir, "replacement");
  await writeFile(replacement, '#!/bin/sh\necho ready > "' + join(dir, "switched") + '"\nexec /bin/sleep 120\n', {
    mode: 0o700,
  });
  env.REX_TEST_WORKER = worker;
  effort("config", "set", "burst.agents.stub", JSON.stringify({ cmd: replacement, kind: "opencode" }));
  assert.equal(effort("switch", worker, "--agent", "stub").trim(), worker);
  const afterSwitch = JSON.parse(await readFile(join(dir, "WriteTest", "state.json"), "utf8"));
  assert.equal(afterSwitch.transcripts[worker].kind, "opencode");
  assert.equal(afterSwitch.transcripts[worker].previous[0].session_id, "thread-test");
  assert.match(effort("retire", worker, "--json"), /retired worker/);
  assert(JSON.parse(effort("archived", "--json")).some((b) => b.id === worker));
  if (reference) compare("WriteTest", writeSid, "archived");
  assert.match(effort("archive", "--json"), /would kill/);
  assert.match(effort("archive", "--yes", "--json"), /kill/);
  assert(!rex("session", "list").sessions.some((s) => s.label === "WriteTest"));
  console.log(
    "Created and archived a private effort. Burst, holds, transcript, signal, handoff, harness switch and retirement passed with a shell stub.",
  );
} finally {
  if (!daemon) {
    const lock = await readFile(join(dir, "Runtime", "engine.lock"), "utf8").catch(() => "");
    daemon = Number(/^serve (\d+)/.exec(lock)?.[1]);
  }
  if (daemon) {
    try {
      process.kill(daemon, "SIGTERM");
    } catch {}
  }
  if (server) {
    server.kill();
    await ended;
  }
  await rm(dir, { recursive: true, force: true });
}
