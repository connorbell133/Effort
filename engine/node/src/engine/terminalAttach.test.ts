import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("the host authorizes only the exact local Rex session, terminal, and compatible socket", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-attach-"));
  const socketPath = join(dir, "Rex Server.sock");
  const socket = createServer();
  t.after(async () => {
    try {
      if (socket.listening) await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  const listening = once(socket, "listening");
  socket.listen(socketPath);
  await listening;

  const callsPath = join(dir, "calls.jsonl");
  const rexPath = join(dir, "rex.json");
  const endpoint = (path: string) => pathToFileURL(path).href.replace(/^file:/, "unix:");
  const fixtureEnv = {
    HOME: dir, PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state"),
  };
  // Node's subprocess lookup and inherited variables use the real environment.
  const previousEnv = { ...process.env };
  Object.assign(process.env, fixtureEnv);
  t.after(() => {
    for (const key of Object.keys(fixtureEnv)) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({ session: "Selected project" }));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n");
const fixture = JSON.parse(readFileSync(${JSON.stringify(rexPath)}, "utf8"));
if (args[0] === "session" && args[2] === "Missing") process.exit(1);
console.log(JSON.stringify(fixture[args[0]]));
`, { mode: 0o700 });
  const { authorizeTerminalAttach } = await import("./terminalAttach.ts");
  const block = "block:00000003-e94c-42ba-8c12-3bb8373edf18";
  const session = "session:00000001-e9a0-4268-ad80-8f48c11af223";
  const otherSession = "session:another";
  const params = { host: "local", effort: "Fixture", block } as const;
  const expected = { ...params, session, rexHost: "rex-local", socketPath, apiRevision: 31 };
  const metadata = {
    block: { session_id: session, block: { host_id: "rex-local", block_id: block, creator_name: "com.superlogical.terminal" } },
    session: { session_id: session },
    server: { host_id: "rex-local", endpoint: endpoint(socketPath), api_revision: 31 },
  };
  const fixture = (changed: object = {}) => writeFileSync(rexPath, JSON.stringify({ ...metadata, ...changed }));
  fixture();
  await assert.rejects(authorizeTerminalAttach(params, false), { code: "invalid_request" });
  // A JS peer can send a host value outside the protocol type.
  await assert.rejects(authorizeTerminalAttach({ ...params, host: "remote" as "local" }, true), { code: "invalid_request" });
  await assert.rejects(authorizeTerminalAttach({ ...params, effort: "../Fixture" }, true), { code: "invalid_request" });
  assert.equal(existsSync(callsPath), false);

  assert.deepEqual(await authorizeTerminalAttach(params, true), expected);
  const commands = readFileSync(callsPath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(commands.slice(0, 2).sort(), [
    ["server", "status", "--json"], ["session", "inspect", "Selected project", "--json"],
  ]);
  assert.deepEqual(commands[2], ["block", "inspect", "-s", session, block, "--json"]);
  assert.deepEqual(await authorizeTerminalAttach({ ...params, effort: "Plain session" }, true), { ...expected, effort: "Plain session" });
  await assert.rejects(authorizeTerminalAttach({ ...params, effort: "Missing" }, true));
  assert.deepEqual(await authorizeTerminalAttach({ ...params, session }, true), expected);
  await assert.rejects(authorizeTerminalAttach({ ...params, session: otherSession }, true), /session changed/);

  for (const changed of [
    { ...metadata.block, session_id: otherSession },
    { ...metadata.block, block: { ...metadata.block.block, block_id: "block:other-checkout" } },
    { ...metadata.block, block: { ...metadata.block.block, creator_name: "com.superlogical.browser" } },
    { ...metadata.block, block: { ...metadata.block.block, host_id: "rex-remote" } },
  ]) {
    fixture({ block: changed });
    await assert.rejects(authorizeTerminalAttach(params, true), /not a local Rex terminal/);
  }
  fixture({ server: { ...metadata.server, api_revision: 32 } });
  await assert.rejects(authorizeTerminalAttach(params, true), /compatible local server/);
  fixture({ server: { ...metadata.server, host_id: undefined } });
  await assert.rejects(authorizeTerminalAttach(params, true), /compatible local server/);
  for (const remote of ["tcp://remote.example/terminal", "unix://remote.example/tmp/rex.sock", "unix:///tmp/rex%00.sock"]) {
    fixture({ server: { ...metadata.server, endpoint: remote } });
    await assert.rejects(authorizeTerminalAttach(params, true), /local Unix terminal socket/);
  }
  const regular = join(dir, "ordinary-file");
  const alias = join(dir, "socket-link");
  writeFileSync(regular, "");
  symlinkSync(socketPath, alias);
  for (const unusable of [regular, alias]) {
    fixture({ server: { ...metadata.server, endpoint: endpoint(unusable) } });
    await assert.rejects(authorizeTerminalAttach(params, true), /usable local Unix terminal socket/);
  }
});
