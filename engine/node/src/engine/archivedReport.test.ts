import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_FILE_BYTES } from "../adapters/fileLinkPolicy.ts";

const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
const effort = "Atlas";
const block = "block:helper";
const failure = { code: "operation_failed", error: "Archived report unavailable" };

async function fixture(root: string, name: string) {
  const home = join(root, name, "home");
  const state = join(root, name, "state");
  const cwd = join(root, name, "repo");
  const archive = join(state, effort);
  const reports = join(archive, "reports");
  const report = join(reports, "report #%.md");
  await Promise.all([mkdir(join(home, "efforts"), { recursive: true }), mkdir(cwd, { recursive: true }), mkdir(reports, { recursive: true })]);
  await writeFile(join(home, "efforts", effort + ".json"), JSON.stringify({ session: effort }));
  await writeFile(report, `# ${name} archived synthetic report\n`);
  const row = { name: "Helper", cwd, report, closed_at: "2026-12-13T10:00:00.000Z" };
  const stateFile = join(archive, "state.json");
  const put = (archived: object, predecessors = {}) => writeFile(stateFile, JSON.stringify({ archived, predecessors }));
  await put({ [block]: row });
  const socket = join(state, "serve.sock");
  const env = {
    HOME: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: state,
    REX_SERVER: `unix://${join(root, name, "no-rex.sock")}`,
    PATH: "/usr/bin:/bin",
  };
  return { env, socket, row, put, report, reports, cwd, stateFile };
}

type Owner = Awaited<ReturnType<typeof fixture>>;
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

async function start(owner: Owner) {
  const child = spawn(process.execPath, [entry, "serve", "--daemon"], { env: owner.env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", chunk => { stderr += String(chunk); });
  for (let i = 0; !existsSync(owner.socket) && running(child) && i < 200; i++) await delay(20);
  if (!running(child) || !existsSync(owner.socket)) {
    await stop(child);
    assert.fail(stderr || "Private fixture owner failed to start");
  }
  return child;
}

async function stop(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (!running(child)) return;
  const exit = once(child, "exit");
  child.kill(signal);
  const force = setTimeout(() => child.kill("SIGKILL"), 1500).unref();
  await exit.finally(() => clearTimeout(force));
}

async function connect(owner: Owner): Promise<Socket> {
  const socket = createConnection(owner.socket);
  await once(socket, "connect");
  return socket;
}

function send(socket: Socket, request: object) {
  socket.write(JSON.stringify(request) + "\n");
}

const request = (path: string, id = 1) => ({
  id, version: 1, audience: "app", op: "archived.report", params: { effort, block, path },
});
async function ask(owner: Owner, message: object, id: number) {
  const socket = await connect(owner);
  const lines = createInterface({ input: socket });
  let link: unknown;
  send(socket, message);
  try {
    for await (const line of lines) {
      const frame = JSON.parse(line);
      if (frame.link) link = frame.link;
      if (frame.id === id) return { frame, link };
    }
  } finally {
    socket.destroy();
  }
  throw Error("Private fixture owner did not answer");
}
async function expectRefused(owner: Owner, path: string) {
  const { frame } = await ask(owner, request(path), 1);
  assert.deepEqual(frame, { id: 1, version: 1, ...failure });
}

test("the private socket reads only its exact recorded text report with Rex down", { timeout: 20000 }, async t => {
  const root = await realpath(await mkdtemp("/tmp/effort-reports-"));
  const children: ChildProcess[] = [];
  t.after(async () => {
    await Promise.all(children.map(child => stop(child)));
    await rm(root, { recursive: true, force: true });
  });
  const [a, b] = await Promise.all([fixture(root, "a"), fixture(root, "b")]);
  children.push(await start(a));
  children.push(await start(b));
  for (const [owner, marker] of [[a, "a"], [b, "b"]] as const) {
    const { frame: ping } = await ask(owner, { id: 11, op: "ping" }, 11);
    assert.ok(ping.result.protocol.operations.includes("archived.report"));
    const { frame, link } = await ask(owner, request(owner.report), 1);
    assert.equal(link, "down");
    assert.deepEqual({ ...frame.result, mtime: undefined }, {
      path: owner.report, kind: "text", text: `# ${marker} archived synthetic report\n`, truncated: false, mtime: undefined,
    });
  }

  const unrecorded = join(a.reports, "unrecorded.md");
  await writeFile(unrecorded, "# Unrecorded but in root");
  await expectRefused(a, unrecorded);
  await expectRefused(a, b.report);
  await expectRefused(b, a.report);
  const { frame: noAudience } = await ask(a, { ...request(a.report), audience: undefined }, 1);
  assert.equal(noAudience.code, "unsupported_operation");
  assert.equal(noAudience.result, undefined);
  const { frame: legacy } = await ask(a, { ...request(a.report), version: undefined }, 1);
  assert.equal(legacy.result, undefined);

  // Even an exact path from the archive cannot escape the selected owner's roots.
  await a.put({ [block]: { ...a.row, report: b.report } });
  await expectRefused(a, b.report);
  const sameRootLink = join(a.reports, "same-root-link.md");
  const foreignLink = join(a.reports, "foreign-link.md");
  const parentLink = join(a.cwd, "report-dir");
  await symlink(a.report, sameRootLink);
  await symlink(b.report, foreignLink);
  await symlink(a.reports, parentLink);
  const secret = join(a.reports, ".ENV");
  const binary = join(a.reports, "bytes.txt");
  const image = join(a.reports, "image.png");
  await writeFile(secret, "synthetic secret placeholder");
  await writeFile(binary, Buffer.concat([Buffer.alloc(9_000, "a"), Buffer.from([0])]));
  await writeFile(image, "# Text in a raster filename");
  for (const refused of [sameRootLink, foreignLink, join(parentLink, "report #%.md"), secret, binary, image, a.reports]) {
    await a.put({ [block]: { ...a.row, report: refused } });
    await expectRefused(a, refused);
  }

  await a.put({ [block]: a.row, "block:duplicate": { ...a.row, id: block } });
  await expectRefused(a, a.report);
  await a.put({ [block]: a.row }, { "block:successor": block });
  await expectRefused(a, a.report);
  await a.put({});
  await expectRefused(a, a.report);
  await a.put({ [block]: { ...a.row, report: unrecorded } });
  await expectRefused(a, a.report);
  await a.put({ [block]: a.row });
  await writeFile(a.report, "a".repeat(MAX_FILE_BYTES - 1) + "é followed by more");
  const { frame: bounded } = await ask(a, request(a.report), 1);
  assert.equal(bounded.result.truncated, true);
  assert.equal(bounded.result.text.length, MAX_FILE_BYTES - 1);
  assert.ok(!bounded.result.text.includes("�"));

  await rm(a.cwd, { recursive: true });
  assert.equal((await ask(a, request(a.report), 1)).frame.result.path, a.report);
  const savedState = a.stateFile + ".saved";
  await rename(a.stateFile, savedState);
  await symlink(savedState, a.stateFile);
  await expectRefused(a, a.report);
  await rm(a.stateFile);
  await rename(savedState, a.stateFile);
  await rm(a.report);
  await expectRefused(a, a.report);
});

test("a pending read on a dead private owner does not follow its replacement", { timeout: 15000 }, async t => {
  const root = await realpath(await mkdtemp("/tmp/effort-report-restart-"));
  const children: ChildProcess[] = [];
  t.after(async () => {
    await Promise.all(children.map(child => stop(child)));
    await rm(root, { recursive: true, force: true });
  });
  const owner = await fixture(root, "a");
  const first = await start(owner);
  children.push(first);
  const socket = await connect(owner);
  const lines = createInterface({ input: socket });
  const received: unknown[] = [];
  lines.on("line", line => received.push(JSON.parse(line)));
  lines.on("error", () => {});
  const closed = new Promise(resolve => socket.once("close", resolve));
  assert.ok(first.kill("SIGSTOP"));
  const stopped = () => execFileSync("ps", ["-o", "stat=", "-p", String(first.pid)], { encoding: "utf8" }).trim().startsWith("T");
  for (let i = 0; !stopped() && i < 50; i++) await delay(10);
  assert.ok(stopped(), "the exact fixture owner is stopped before queuing its request");
  send(socket, request(owner.report, 42));
  await stop(first, "SIGKILL");
  await closed;
  assert.ok(!received.some(frame => (frame as { id?: unknown }).id === 42));

  await writeFile(owner.report, "# replacement synthetic report");
  // The usual private owner startup replaces its own stale socket after the previous PID is gone.
  const oldSocket = owner.socket;
  await rm(oldSocket, { force: true });
  children.push(await start(owner));
  const { frame } = await ask(owner, request(owner.report, 42), 42);
  assert.equal(frame.result.text, "# replacement synthetic report");
});
