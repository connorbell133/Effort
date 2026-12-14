import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the desktop public SDK provisions a project and persists setup edits without a public CLI process", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync("/tmp/effort-desktop-setup-"));
  const repo = join(root, "project"), state = join(root, "state");
  const install = join(root, "install"), unwelcome = join(root, "unexpected-cli");
  const env = { HOME: root, PATH: root + ":/usr/bin:/bin", SHELL: "/bin/sh", REX_EFFORT_HOME: root, REX_EFFORT_STATE: state };
  const executable = new URL("../../../../engine/node/bin/rex-effort-engine", import.meta.url);
  const fake = new URL("../../../../engine/node/src/engine/fixtures/provisioning-rex.cjs", import.meta.url);
  const appPath = new URL("../main/appPath.ts", import.meta.url);
  const connection = new URL("../main/rexConnection.ts", import.meta.url);
  const handlers = new URL("../main/handlers.ts", import.meta.url);
  const sdk = new URL("../main/sdkRelay.ts", import.meta.url);
  mkdirSync(repo);
  mkdirSync(join(install, "bin"), { recursive: true });
  mkdirSync(join(install, "engine/node/bin"), { recursive: true });
  symlinkSync(fileURLToPath(executable), join(install, "engine/node/bin/rex-effort-engine"));
  writeFileSync(join(install, "bin/rex-effort"), 'require("node:fs").appendFileSync(' + JSON.stringify(unwelcome) + ', JSON.stringify(process.argv.slice(2))); process.exit(86);');
  writeFileSync(join(root, "rex"), "#!" + process.execPath + "\n" + readFileSync(fake, "utf8"), { mode: 0o700 });
  writeFileSync(join(root, "sessions.json"), "[]");
  writeFileSync(join(root, "fixture"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(root, "burst.json"), JSON.stringify({
    agents: { fixture: { cmd: "fixture", kind: "opencode" } },
    profiles: { fixture: { agent: "fixture" }, later: { agent: "fixture" } },
    default: "fixture", worktrees: join(root, "trees"),
  }));
  execFileSync("git", ["-C", repo, "init", "-qb", "main"], { env });
  execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "file"], { env });

  let daemon: ReturnType<typeof startDaemon> | undefined;
  t.after(async () => {
    await stopDaemon();
    rmSync(root, { recursive: true, force: true });
  });
  function startDaemon() {
    const child = spawn(process.execPath, [fileURLToPath(executable), "serve", "--daemon"], { cwd: repo, env, stdio: ["ignore", "ignore", "inherit"] });
    return { child, stopped: once(child, "exit") };
  }
  async function stopDaemon() {
    if (!daemon) return;
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGTERM");
    await daemon.stopped;
    daemon = undefined;
  }
  async function runDesktop(body: string) {
    const code = `
      import assert from "node:assert/strict";
      import { setTimeout as delay } from "node:timers/promises";
      import { setAppPath } from ${JSON.stringify(appPath.href)};
      import { handlers, setSetupJournal } from ${JSON.stringify(handlers.href)};
      import * as rex from ${JSON.stringify(connection.href)};
      import { sdkRelay } from ${JSON.stringify(sdk.href)};
      setAppPath(${JSON.stringify(join(install, "app"))});
      setSetupJournal(${JSON.stringify(join(root, "desktop"))});
      rex.start({ ...sdkRelay, trace: (_operation, run) => run({}) });
      try {
        for (let i = 0; i < 250 && !rex.up(); i++) await delay(30);
        assert(rex.up(), "desktop SDK did not connect");
        const checkout = ${JSON.stringify(repo)};
        ${body}
      } finally { rex.stop(); }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let diagnostics = "";
    child.stderr.on("data", chunk => { diagnostics += chunk; });
    const [status] = await once(child, "close", { signal: AbortSignal.timeout(25_000) }).catch(error => {
      child.kill("SIGKILL");
      throw Error(diagnostics, { cause: error });
    });
    assert.equal(status, 0, diagnostics);
    assert.equal(existsSync(unwelcome), false, existsSync(unwelcome) ? readFileSync(unwelcome, "utf8") : undefined);
  }
  daemon = startDaemon();
  await runDesktop(`
    const made = await handlers.newEffort({ name: "Desk Fixture", dir: checkout });
    assert.equal(made.name, "Desk-Fixture");
    const owner = await handlers.inspectProject(made.name);
    const lead = await handlers.openProjectLead(made.name, "local", undefined, owner.key);
    await delay(100);
    const reused = await handlers.openProjectLead(made.name, "local", undefined, owner.key);
    assert.equal(reused.disposition, "reused");
    assert.equal(reused.orchestrator, lead.orchestrator);
    assert.equal((await handlers.projectProvider(made.name)).existing, true);
    await handlers.configSet(made.name, "burst.default", "later", true);
    const profile = { agent: "fixture", model: "007", shared: true, skills: ["profile-test"] };
    await handlers.configSet(made.name, "burst.profiles.desk", JSON.stringify(profile), true);
    await handlers.configSet(made.name, "burst.profiles.desk-copy", JSON.stringify(profile), true);
    await handlers.promptSet(made.name, "desk-proof.md", "-literal\\nFrom the desktop");
    assert.equal((await handlers.prompt(made.name, "desk-proof.md")).text.trimEnd(), "-literal\\nFrom the desktop");
    const notes = await handlers.addNote(made.name, "Desktop note");
    assert.equal(notes.filter(note => note.text === "Desktop note").length, 1);
  `);
  await stopDaemon();
  daemon = startDaemon();
  await runDesktop(`
    const rows = await handlers.settings("Desk-Fixture", true);
    assert.equal(rows.find(row => row.key === "burst.default").value, "later");
    assert.equal(rows.find(row => row.key === "burst.profiles.desk.model").value, "007");
    assert.deepEqual(rows.find(row => row.key === "burst.profiles.desk-copy.skills").value, ["profile-test"]);
    assert.equal((await handlers.prompt("Desk-Fixture", "desk-proof.md")).text.trimEnd(), "-literal\\nFrom the desktop");
    assert.equal((await handlers.notes("Desk-Fixture")).filter(note => note.text === "Desktop note").length, 1);
  `);
  const sessions = JSON.parse(readFileSync(join(root, "sessions.json"), "utf8")) as { label: string }[];
  assert.equal(sessions.filter(s => s.label === "Desk Fixture").length, 1);
  assert.equal(sessions.filter(s => s.label.includes(" lead-")).length, 1);
});
