import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertSnapshotsThroughOwner } from "../src/fixtures/snapshotOwner.ts";
import { assertServiceThroughOwner } from "../src/fixtures/connectedOwner.ts";

const suppliedArtifact = process.env.EFFORT_CLI_ARTIFACT_ROOT;
const suppliedCommands = process.env.EFFORT_CLI_COMMANDS_INPUT;
assert.equal(Boolean(suppliedArtifact), Boolean(suppliedCommands), "Supply the extracted CLI and its exact command JSON together");

test("reject non-portable CLI build inputs and preserve the current artifact", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-cli-inputs-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "cli"), sdk = join(root, "sdk"), output = join(root, "installed");
  const commands = join(root, "metadata", "commands.json");
  const builder = join(cli, "scripts", "build.mjs");
  const fixtureFile = (path, content = "fixture\n") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  fixtureFile(commands, '{"serve":{"description":"fixture","args":[]}}');
  fixtureFile(join(cli, "package.json"), '{"name":"@effort/cli","version":"0.1.0"}');
  fixtureFile(join(sdk, "package.json"), '{"name":"@effort/client-ts","version":"0.1.0"}');
  for (const path of ["cli/bin/rex-effort", "cli/src/lib/run.ts", "sdk/dist/index.js", "sdk/dist/node.js", "sdk/dist/protocol.js"]) {
    fixtureFile(join(root, path));
  }
  mkdirSync(dirname(builder), { recursive: true });
  cpSync(new URL("./build.mjs", import.meta.url), builder);
  for (const path of ["main.ts", "commandMetadata.ts", "excluded.test.ts", "fixtures"]) {
    symlinkSync(join(root, "absent"), join(cli, "src", path));
  }
  const build = () => spawnSync(process.execPath, [builder, "--commands", commands, "--sdk", sdk, "--output", output],
    { cwd: root, encoding: "utf8", timeout: 5_000 });
  const valid = build();
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(readFileSync(join(output, "src/main.ts"), "utf8"), 'export { runCli as main } from "./dispatch.ts";\n');
  assert.deepEqual(readdirSync(join(output, "src")).sort(), ["commandMetadata.ts", "commands.json", "lib", "main.ts"]);
  const manifest = join(output, "cli-artifact.json");
  const original = readFileSync(manifest);
  const rejects = (path, message) => {
    const result = build();
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(message + path), result.stderr);
    assert.deepEqual(readFileSync(manifest), original);
    assert.ok(!readdirSync(root).some(name => name.startsWith(".cli-artifact-")));
  };
  const linkedResources = ["cli/bin/rex-effort", "cli/src/lib/run.ts", "cli/src/lib", "sdk/dist/protocol.js"];
  const linkedFiles = [join(cli, "package.json"), join(sdk, "package.json"), commands];
  for (const [path, message] of [
    ...linkedResources.map(path => [join(root, path), "Non-portable CLI build resource: "]),
    ...linkedFiles.map(path => [path, "Expected a regular CLI build input file: "]),
  ]) {
    const saved = join(root, "outside");
    renameSync(path, saved);
    symlinkSync(saved, path);
    try { rejects(path, message); }
    finally {
      rmSync(path);
      renameSync(saved, path);
    }
  }

  const socket = createServer();
  const socketPath = join(cli, "src", "owner.sock");
  socket.listen(socketPath);
  await once(socket, "listening");
  try { rejects(socketPath, "Non-portable CLI build resource: "); }
  finally { await new Promise(resolve => socket.close(resolve)); }
});

test(suppliedArtifact ? "exercise the exact extracted CLI artifact" : "assemble the public CLI from declared inputs without engine or desktop source", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-artifact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = join(dir, "isolated");
  mkdirSync(workspace);
  const output = suppliedArtifact ? realpathSync(suppliedArtifact) : join(workspace, "installed");
  const commands = suppliedCommands ? realpathSync(suppliedCommands) : join(workspace, "commands.json");
  if (!suppliedArtifact) {
    const cli = fileURLToPath(new URL("../", import.meta.url));
    const commandsSource = fileURLToPath(new URL("../../../engine/node/src/engine/commands.json", import.meta.url));
    const sdk = fileURLToPath(new URL("../../../packages/client-ts", import.meta.url));
    const staged = join(workspace, "cli");
    mkdirSync(staged);
    for (const part of ["bin", "src", "scripts", "package.json"]) {
      cpSync(join(cli, part), join(staged, part), { recursive: true, filter: name => !name.endsWith("node_modules") });
    }
    // The assembler needs neither the checkout entry nor its command metadata import.
    for (const name of ["main.ts", "commandMetadata.ts"]) rmSync(join(staged, "src", name));
    cpSync(commandsSource, commands);
    execFileSync(process.execPath, [join(staged, "scripts", "build.mjs"), "--commands", commands,
      "--sdk", sdk, "--output", output], { cwd: workspace, stdio: "pipe" });
  }
  const entry = join(output, "bin", "rex-effort");
  const run = (...args) => execFileSync(process.execPath, [entry, ...args], { cwd: workspace, encoding: "utf8" });
  assert.equal(existsSync(join(workspace, "engine")), false);
  assert.equal(existsSync(join(workspace, "apps", "desktop")), false);
  assert.match(run("--help"), /usage: rex-effort/i);
  assert.match(run("service", "--help"), /the service block's name/);
  assert.deepEqual(readFileSync(join(output, "src", "commands.json")), readFileSync(commands));
  assert.equal(existsSync(join(output, "engine")), false);
  assert.equal(existsSync(join(output, "apps")), false);
  assert.equal(existsSync(join(output, "src", "fixtures")), false);
  // The legacy modules must be absent even as dormant dynamic imports.
  const sources = join(output, "src");
  for (const file of readdirSync(sources, { recursive: true }).filter(path => path.endsWith(".ts"))) {
    const source = readFileSync(join(sources, file), "utf8");
    assert.doesNotMatch(source, /(?:engine\/node\/src|web\/server\/headless|desktop\/src)\b/, file);
  }
  const { executable, readExecutable, resources } = JSON.parse(readFileSync(join(output, "cli-artifact.json"), "utf8"));
  assert.equal(executable, "bin/rex-effort");
  assert.ok(resources.every(path => existsSync(join(output, path))));

  await t.test("the bundled CLI starts its adjacent engine with the current runtime", async () => {
    const resources = join(dir, "Resources");
    const engineBin = join(resources, "engine", "node", "bin");
    const state = join(dir, "bundled-state");
    mkdirSync(engineBin, { recursive: true });
    mkdirSync(state);
    cpSync(output, join(resources, "cli"), { recursive: true });
    writeFileSync(join(engineBin, "rex-effort-engine"), `
const { createServer } = require("node:net");
const { createInterface } = require("node:readline");
const { join } = require("node:path");
if (JSON.stringify(process.argv.slice(2)) !== '["serve","--connect"]') process.exit(2);
createServer(socket => {
  socket.write(JSON.stringify({ link: "up", engine: "typescript" }) + "\\n");
  createInterface({ input: socket }).on("line", line => {
    const { id } = JSON.parse(line);
    socket.write(JSON.stringify({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["portfolio"] } } }) + "\\n");
  });
}).listen(join(process.env.REX_EFFORT_STATE, "serve.sock"));
`, { mode: 0o755 });
    const probe = `
      const { withCliEngine } = await import(process.argv[1]);
      await withCliEngine(async () => console.log("bundled owner ready"), { operation: "portfolio" });
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe,
      pathToFileURL(join(resources, "cli/src/localEngine.ts")).href], {
      cwd: workspace, env: { ...process.env, PATH: "/usr/bin:/bin", REX_EFFORT_STATE: state }, timeout: 4000,
    });
    assert.equal(stdout.trim(), "bundled owner ready");
  });

  const privateBin = join(dir, "private");
  mkdirSync(privateBin);
  const privateEngine = join(privateBin, "rex-effort-engine");
  const gateway = join(privateBin, "gateway.mjs");
  writeFileSync(privateEngine, [
    "#!/usr/bin/env node",
    'const fs = require("node:fs");',
    'const args = process.argv.slice(2);',
    'if (["transcript", "touched", "supervise"].includes(args[0])) {',
    '  const { REX_BLOCK: block, REX_SESSION: session, REX_EFFORT_DIRECT_ENGINE: direct } = process.env;',
    '  process.stdout.write(JSON.stringify({ args, input: fs.readFileSync(0).toString("base64"), block, session, direct, cwd: process.cwd(), pid: process.pid }));',
    '  process.stderr.write("private " + args[0]);',
    '  process.exitCode = 37;',
    '} else {',
    '  console.log(JSON.stringify({ args, input: args.includes("--connect") ? fs.readFileSync(0, "utf8") : null }));',
    '  if (args.includes("--uninstall")) process.exitCode = 37;',
    '}',
    "",
  ].join("\n"), { mode: 0o755 });
  writeFileSync(gateway, 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  const env = { ...process.env, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "offline"),
    PATH: privateBin + delimiter + process.env.PATH };
  delete env.REX_EFFORT_GATEWAY_ENTRY;
  const call = (args, options = {}) => spawnSync(process.execPath, [entry, ...args], {
    cwd: workspace, env, encoding: "utf8", ...options,
  });
  const relay = call(["serve", "--connect"], { input: '{"op":"ping"}\n' });
  assert.equal(relay.status, 0, relay.stderr);
  assert.deepEqual(JSON.parse(relay.stdout), { args: ["serve", "--connect"], input: '{"op":"ping"}\n' });
  const uninstall = call(["serve", "--uninstall"]);
  assert.equal(uninstall.status, 37, uninstall.stderr);
  assert.deepEqual(JSON.parse(uninstall.stdout), { args: ["serve", "--uninstall"], input: null });
  const password = call(["serve", "--password", "show"], { env: { ...env, REX_EFFORT_GATEWAY_ENTRY: gateway } });
  assert.equal(password.status, 0, password.stderr);
  assert.deepEqual(JSON.parse(password.stdout), ["--password", "show"]);
  const help = call(["serve", "--password", "reset", "--help"], { env: { ...env, REX_EFFORT_GATEWAY_ENTRY: gateway } });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /usage: rex-effort serve/);
  const invalid = call(["serve", "--unrecognized"]);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /unknown option: --unrecognized/);

  await t.test("installed hook forwarding preserves ambient context and standard streams", () => {
    const context = { ...env, REX_BLOCK: "block:origin", REX_SESSION: "session:origin", REX_EFFORT_DIRECT_ENGINE: "0" };
    const input = Buffer.from([0xff, 0x00, 0x0a, 0xe2, 0x98, 0x83]);
    for (const args of [["transcript"], ["touched"], ["touched", "--check"]]) {
      const result = call(args, { env: context, input, timeout: 5_000 });
      assert.equal(result.status, 37, result.stderr);
      assert.equal(result.stderr, "private " + args[0]);
      const { pid, ...payload } = JSON.parse(result.stdout);
      assert.notEqual(pid, result.pid);
      assert.deepEqual(payload, {
        args, input: input.toString("base64"), block: "block:origin", session: "session:origin", direct: "0", cwd: realpathSync(workspace),
      });
    }
    for (const command of ["transcript", "touched"]) {
      const help = call([command, "--help"]);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, new RegExp("usage: rex-effort " + command));
      const invalid = call([command, "--unknown"]);
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stdout, "");
      assert.equal(invalid.stderr, "unknown option: --unknown\n");
      const selected = call(["-e", "Fixture", command], { env: context, input });
      assert.equal(selected.status, 37, selected.stderr);
      assert.deepEqual(JSON.parse(selected.stdout).args, [command, "--effort", "Fixture"]);
    }
    const guard = call(["guard", "git-command", "status"]);
    assert.equal(guard.status, 1);
    assert.equal(guard.stdout, "");
    assert.equal(guard.stderr, "unknown command: guard\n");
  });

  await t.test("installed edit guard uses the advertised owner and never replays an ambiguous result", async t => {
    const state = join(dir, "guard");
    mkdirSync(state);
    const connections = new Set();
    const seen = [];
    let advertised = true;
    let answer;
    const owner = createServer(socket => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
      socket.write('{"link":"down","engine":"typescript","version":1}\n');
      createInterface({ input: socket }).on("line", line => {
        const request = JSON.parse(line);
        if (request.op === "ping") {
          const operations = advertised ? ["checkout.touched"] : [];
          socket.write(JSON.stringify({ id: request.id, result: { runtime: "typescript", protocol: { version: 1, operations } } }) + "\n");
          return;
        }
        seen.push(request);
        if (answer === undefined) socket.destroy();
        else socket.write(JSON.stringify({ version: 1, id: request.id, ...answer }) + "\n");
      });
    });
    owner.listen(join(state, "serve.sock"));
    await once(owner, "listening");
    t.after(async () => {
      for (const socket of connections) socket.destroy();
      await new Promise(resolve => owner.close(resolve));
    });
    const input = JSON.stringify({ cwd: workspace, tool_use_id: "tool:1", session_id: "thread-1", tool_name: "apply_patch",
      tool_input: { command: "*** Update File: src/a\n*** Move to: src/b\n*** Delete File: src/a" } }) + "\n";
    const guard = async () => {
      const child = spawn(process.execPath, [entry, "touched", "--check"], {
        cwd: workspace, env: { ...env, HOME: state, REX_EFFORT_HOME: state, REX_EFFORT_STATE: state,
          REX_EFFORT_DIRECT_ENGINE: "0", REX_BLOCK: "block:worker" }, timeout: 5000,
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", bytes => { stdout += bytes; });
      child.stderr.on("data", bytes => { stderr += bytes; });
      const closed = once(child, "close");
      child.stdin.end(input);
      const [code, signal] = await closed;
      assert.equal(signal, null);
      return { code, stdout, stderr };
    };
    answer = { result: { status: "done", output: "", warnings: [] } };
    assert.deepEqual(await guard(), { code: 0, stdout: "", stderr: "" });
    assert.deepEqual(seen[0], { id: 2, op: "checkout.touched", version: 1, params: {
      files: [join(workspace, "src/a"), join(workspace, "src/b")], block: "block:worker", by: "block:worker",
      session: "thread-1", tool: "tool:1", check: true, failed: false,
    } });

    const denial = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Owner denied edit" } };
    answer = { result: { status: "done", output: JSON.stringify(denial), warnings: ["Owner warning"] } };
    assert.deepEqual(await guard(), { code: 0, stdout: JSON.stringify(denial) + "\n", stderr: "Owner warning\n" });
    for (const ambiguous of [undefined, { result: { status: "done", output: "", warnings: "invalid" } },
      { code: "unsupported_operation", error: "late refusal" }]) {
      answer = ambiguous;
      const result = await guard();
      assert.equal(result.code, 0);
      assert.equal(result.stderr, "");
      assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, "deny");
    }
    assert.equal(seen.length, 5);

    answer = { result: { status: "use-local" } };
    advertised = false;
    const legacy = await guard();
    assert.equal(seen.length, 5, "no hook dispatch to an older owner without the capability");
    advertised = true;
    const local = await guard();
    assert.equal(seen.length, 6, "the owner gave an explicit no-effect refusal");
    for (const result of [legacy, local]) {
      assert.equal(result.code, 37);
      assert.equal(result.stderr, "private touched");
      const forwarded = JSON.parse(result.stdout);
      assert.equal(Buffer.from(forwarded.input, "base64").toString(), input);
      assert.equal(forwarded.direct, "1");
    }
  });

  await t.test("managed writes stop when the running owner cannot authorize the caller", async t => {
    const state = join(dir, "caller-refused");
    mkdirSync(state);
    const requests = [];
    let resolvesCaller = true;
    const owner = createServer(socket => {
      socket.on("error", () => socket.destroy());
      socket.write('{"link":"up","engine":"typescript","version":1}\n');
      createInterface({ input: socket }).on("line", line => {
        const { id, op } = JSON.parse(line);
        requests.push(op);
        const operations = ["queue.cancel", "checkout.hold", "burst.create"];
        if (resolvesCaller) operations.push("caller.resolve");
        const result = op === "ping" ? { runtime: "typescript", protocol: { version: 1, operations } } : null;
        socket.write(JSON.stringify(op === "ping" ? { id, result } : { version: 1, id, result }) + "\n");
      });
    }).listen(join(state, "serve.sock"));
    await once(owner, "listening");
    t.after(() => new Promise(resolve => owner.close(resolve)));
    const invoke = (...args) => promisify(execFile)(process.execPath, [entry, "-e", "Fixture", ...args], {
      cwd: workspace, env: { ...env, REX_EFFORT_STATE: state }, timeout: 12_000,
    });
    for (const args of [["queue", "cancel", "Next"], ["hold", "db:fixture"],
      ["burst", "--after=block:worker", "--approved", "--", "fixture"]]) {
      await assert.rejects(invoke(...args), error => error.code === 1 && error.stdout === "" &&
        error.stderr === "Select a configured effort with -e before running this command.\n");
      assert.deepEqual(requests.splice(0), ["ping", "caller.resolve"]);
    }
    resolvesCaller = false;
    await assert.rejects(invoke("queue", "cancel", "Next"), error => error.code === 1 && error.stdout === "" &&
      error.stderr === "Unsupported engine operation\n");
    assert.deepEqual(requests, ["ping"]);
  });

  await t.test("installed supervise transfers its process, caller effort and uninterpreted harness arguments", () => {
    const harness = ["runner", "--help", "--effort", "nested", "--argv-file", "/tmp/harness arguments.json"];
    const result = call(["--effort=Fixture Effort", "supervise", "--", ...harness], { input: "terminal input\n", timeout: 5_000 });
    assert.equal(result.status, 37, result.stderr);
    assert.equal(result.stderr, "private supervise");
    const { pid, args, input } = JSON.parse(result.stdout);
    assert.equal(pid, result.pid, "the private supervisor must replace the CLI process");
    assert.deepEqual(args, ["supervise", "--effort", "Fixture Effort", "--", ...harness]);
    assert.equal(Buffer.from(input, "base64").toString(), "terminal input\n");

    const help = call(["supervise", "--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /usage: rex-effort supervise/);
    const missing = call(["supervise", "--"]);
    assert.equal(missing.status, 1);
    assert.equal(missing.stderr, "usage: rex-effort supervise -- COMMAND [ARG ...]\n");
  });

  const readEntry = join(output, readExecutable);
  assert.match(execFileSync(process.execPath, [readEntry, "--help"], { cwd: workspace, encoding: "utf8" }), /rex-effort-read serve/);
  const observerSocket = join(dir, "observer.sock");
  const observer = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript-read"}\n');
    createInterface({ input: socket }).once("line", line => {
      const request = JSON.parse(line);
      socket.end(JSON.stringify({ id: request.id, result: { op: request.op } }) + "\n");
    });
  });
  observer.listen(observerSocket);
  await once(observer, "listening");
  try {
    for (const args of [[readEntry, "ping"], [entry, "live", "ping"]]) {
      const { stdout } = await promisify(execFile)(process.execPath, args, {
        cwd: workspace, env: { ...env, REX_EFFORT_READ_SOCKET: observerSocket }, timeout: 10_000,
      });
      assert.deepEqual(JSON.parse(stdout), { op: "ping" });
    }
  } finally {
    await new Promise(resolve => observer.close(resolve));
  }

  const missingOwner = call(["-e", "Fixture", "hold", "port:3000"], {
    env: { HOME: workspace, REX_EFFORT_HOME: workspace, REX_EFFORT_STATE: workspace, PATH: workspace },
    timeout: 12_000,
  });
  assert.equal(missingOwner.status, 1, missingOwner.stderr);
  assert.equal(missingOwner.stdout, "");
  assert.match(missingOwner.stderr, /Install rex-effort-engine on PATH or start the Effort engine/);

  await t.test("a recognized owner must advertise the version and caller capability before a managed workflow", async () => {
    const state = join(dir, "future-state");
    mkdirSync(state);
    const attempted = [];
    let protocol = { version: 999, operations: [] };
    const owner = createServer(socket => {
      socket.write('{"link":"up","engine":"typescript"}\n');
      createInterface({ input: socket }).on("line", line => {
        const { id, op, params } = JSON.parse(line);
        attempted.push(op);
        const result = op === "caller.resolve" ? { effort: "Fixture" }
          : op !== "burst.create" ? { runtime: "typescript", protocol }
          : params.after ? { phase: "queued", effort: params.effort, requestId: params.requestId,
              name: params.name, queueId: "queued-fixture", after: params.after, afterName: "Predecessor" }
            : { phase: "failed", effort: params.effort, requestId: params.requestId,
                message: "Fixture owner refused " + params.name };
        socket.write(JSON.stringify(op === "ping" ? { id, result } : { version: 1, id, result }) + "\n");
      });
    });
    owner.listen(join(state, "serve.sock"));
    await once(owner, "listening");
    try {
      // The installed helper fixture would print its arguments and exit 0 if invoked.
      const managed = {
        HOME: workspace, REX_EFFORT_HOME: workspace, REX_EFFORT_STATE: state, PATH: env.PATH,
        GITHUB_ACTIONS: "true", SSH_AUTH_SOCK: join(dir, "ssh-agent.sock"), GIT_PAGER: "cat",
      };
      const acceptance = { ...managed, XDG_CONFIG_HOME: join(dir, "config-xdg"),
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(dir, "gitconfig") };
      const invoke = (args, env = managed) => promisify(execFile)(process.execPath, [entry, "-e", "Fixture", ...args], {
        cwd: workspace, env, timeout: 8_000,
      });
      const refuse = (args, message, env) => assert.rejects(invoke(args, env), { code: 1, stdout: "", stderr: message + "\n" });
      const queued = ["burst", "--after=block:predecessor", "--approved", "--profile", "fixture", "--name", "Queued", "--", "Fixture task"];
      await refuse(["hold", "port:3000"], "Unsupported engine capabilities");
      await refuse(queued, "Unsupported engine capabilities", acceptance);
      protocol = { version: 1, operations: ["board", "burst.check", "burst.create"] };
      await refuse(["board", "--json"], "Unsupported engine operation");
      await refuse(["burst", "--check", "--approved", "--dir", workspace], "Unsupported engine operation");
      await refuse(["burst", "--approved", "Fixture task"], "Unsupported engine operation");
      await refuse(queued, "Unsupported engine operation", acceptance);
      assert.deepEqual(attempted, Array(6).fill("ping"));

      protocol.operations.push("caller.resolve");
      const scheduled = await invoke(queued, acceptance);
      assert.equal(scheduled.stdout, "queued Queued after Predecessor: it starts in its checkout once rex-effort accept Predecessor\n");
      assert.equal(scheduled.stderr, "");
      for (const [name, placement] of [["Denied", ["--dir", workspace]], ["Failed", []]]) {
        await assert.rejects(invoke(["burst", "--from-orchestrator", "--approved", "--profile", "fixture", "--name", name,
          ...placement, "--", "Fixture task"], acceptance), {
          code: 1, stdout: "", stderr: new RegExp("^Fixture owner refused " + name + " Request "),
        });
      }
      assert.deepEqual(attempted.slice(6).filter(op => op !== "ping"),
        Array.from({ length: 3 }, () => ["caller.resolve", "burst.create"]).flat());
    } finally {
      await new Promise(resolve => owner.close(resolve));
    }
  });

  await assertServiceThroughOwner(t, entry);
  let desktopEntry;
  const stableLauncher = new URL("../../../bin/rex-effort", import.meta.url);
  if (existsSync(stableLauncher)) {
    const resources = join(workspace, "Resources");
    const embeddedCli = join(resources, "apps", "cli");
    mkdirSync(embeddedCli, { recursive: true });
    mkdirSync(join(resources, "bin"));
    for (const path of ["src", "package.json"]) cpSync(join(output, path), join(embeddedCli, path), { recursive: true });
    cpSync(join(output, "node_modules"), join(resources, "node_modules"), { recursive: true });
    desktopEntry = join(resources, "bin", "rex-effort");
    cpSync(stableLauncher, desktopEntry);
    assert.equal(existsSync(join(embeddedCli, "bin", "rex-effort")), false);
  }
  await assertSnapshotsThroughOwner(t, entry, desktopEntry);
});
