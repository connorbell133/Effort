import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import boardFixture from "../../../engine/protocol/board-v1.fixtures.json" with { type: "json" };
import portfolioFixture from "../../../engine/protocol/reads-portfolio-v1.fixtures.json" with { type: "json" };

const repo = new URL("../../../", import.meta.url);
const source = path => fileURLToPath(new URL(path, repo));
const run = promisify(execFile);
const quote = arg => "'" + arg.replaceAll("'", "'\\''") + "'";
const readJsonLines = async path => (await readFile(path, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));

async function shim(path, entry) {
  await writeFile(path, "#!/bin/sh\nexec " + quote(process.execPath) + " " + quote(entry) + ' "$@"\n', { mode: 0o700 });
}

async function temporaryDirectory(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "eft-223-")));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export async function installCli(t) {
  const workspace = await temporaryDirectory(t);
  const install = join(workspace, "cli");
  await run(process.execPath, [source("apps/cli/scripts/build.mjs"),
    "--commands", source("engine/node/src/engine/commands.json"),
    "--sdk", source("packages/client-ts"), "--output", install], { cwd: workspace, timeout: 15_000 });
  return install;
}

const operations = ["caller.resolve", "portfolio", "board", "queue.start", "queue.cancel", "queue.move", "queue.list",
  "checkout.run", "checkout.hold", "burst.create", "burst.check", "block.sendLocal", "verdict.select", "upkeep.apply", "upkeep.preview"];
export const queue = [{
  ...boardFixture.accepted[1].reply.result.queue[0],
  identity: "known-queue-row",
  after: "block:previous",
  after_name: "Previous",
}];

function reply(request, owner) {
  switch (request.op) {
    case "ping": return { runtime: "typescript", protocol: { version: 1, operations } };
    case "caller.resolve": return owner.selected;
    case "portfolio": return portfolioFixture.accepted[0].reply.result;
    case "board": return { ...boardFixture.accepted[0].reply.result, name: "Matrix", session: "Matrix", queue };
    case "queue.start": return "started Next";
    case "queue.cancel": return "cancelled Next";
    case "queue.move":
    case "queue.list": return JSON.stringify(queue);
    case "checkout.hold": return { block: owner.holder, items: request.params.items };
    case "burst.create": return { phase: "queued", effort: "Matrix", requestId: request.params.requestId,
      name: "Queued", queueId: "queue-entry", after: "block:previous", afterName: "Previous" };
    default: throw Error("Unexpected fixture operation: " + request.op);
  }
}

export async function listen(path, owner, onRequest) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    owner.connections++;
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.write(JSON.stringify({ version: 1, link: owner.link, engine: "typescript" }) + "\n");
    createInterface({ input: socket }).on("line", line => {
      const request = JSON.parse(line);
      onRequest(request);
      if (request.op === owner.drop) return socket.destroy();
      const result = reply(request, owner);
      const envelope = request.op === "ping" ? { id: request.id, result } : { id: request.id, version: 1, result };
      socket.write(JSON.stringify(envelope) + "\n");
    });
  });
  server.listen(path);
  await once(server, "listening");
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  };
}

export function mockOwner() {
  return { connections: 0, selected: { effort: "Matrix", block: "block:lead" }, drop: "", link: "up", holder: "block:lead" };
}

export async function routeFixture(t, install) {
  const root = await temporaryDirectory(t);
  const home = join(root, "home"), state = join(root, "s"), tools = join(root, "tools"), caller = join(root, "caller");
  const emptyPath = join(root, "empty"), bootstrapDir = join(root, "engine");
  const xdg = join(caller, "xdg"), git = join(caller, "gitconfig");
  const socket = join(state, "serve.sock");
  const localLog = join(root, "helper.jsonl"), startupLog = join(root, "startup.jsonl");
  const env = { HOME: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, PATH: tools,
    LANG: "C", TZ: "UTC", MATRIX_ACTIONS: localLog, MATRIX_STARTUP: startupLog };
  await Promise.all([home, state, tools, caller, emptyPath, bootstrapDir].map(path => mkdir(path)));
  await Promise.all([mkdir(xdg), writeFile(git, "[user]\n\tname = Matrix Caller\n"), writeFile(localLog, ""), writeFile(startupLog, "")]);

  const privateEngine = join(tools, "rex-effort-engine");
  const privateScript = join(tools, "private.mjs");
  await writeFile(privateScript, `
    import { appendFileSync, readFileSync } from "node:fs";
    const args = process.argv.slice(2);
    appendFileSync(process.env.MATRIX_ACTIONS, JSON.stringify({ args, cwd: process.cwd(), direct: process.env.REX_EFFORT_DIRECT_ENGINE,
      burst: process.env.REX_EFFORT_DIRECT_BURST, xdg: process.env.XDG_CONFIG_HOME, git: process.env.GIT_CONFIG_GLOBAL,
      codex: process.env.CODEX_HOME }) + "\\n");
    if (process.env.MATRIX_SIGNAL === "1") {
      for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
        console.log(signal);
        process.exitCode = signal === "SIGINT" ? 130 : 143;
        process.stdin.destroy();
      });
      process.stdin.resume();
      console.log("ready");
    } else if (args[0] === "doctor") {
      console.log(JSON.stringify({ session: "Matrix", problems: ["fixture diagnosis"] }));
    } else {
      process.stdout.write(readFileSync(0));
      process.stderr.write("private " + args[0] + "\\n");
      process.exitCode = 37;
    }
  `);
  await shim(privateEngine, privateScript);

  const bootstrap = join(bootstrapDir, "separately named engine");
  const bootstrapScript = join(bootstrapDir, "startup.mjs");
  await writeFile(bootstrapScript, `
    import assert from "node:assert/strict";
    import { appendFileSync } from "node:fs";
    import { join } from "node:path";
    import { listen, mockOwner } from ${JSON.stringify(import.meta.url)};
    const log = record => appendFileSync(process.env.MATRIX_STARTUP, JSON.stringify(record) + "\\n");
    const argv = process.argv.slice(2);
    log({ argv });
    assert.deepEqual(argv, ["serve", "--connect"]);
    const owner = mockOwner();
    owner.holder = "starter";
    const close = await listen(join(process.env.REX_EFFORT_STATE, "serve.sock"), owner, request => log({ op: request.op }));
    process.stdin.resume();
    process.stdin.once("end", () => void close());
  `);
  await shim(bootstrap, bootstrapScript);

  const owner = mockOwner();
  const requests = [];
  const running = new Map();
  t.after(async () => {
    for (const [child, done] of running) {
      child.stdin.end();
      child.kill("SIGTERM");
      await done;
    }
  });

  function start(args, { environment, input } = {}) {
    const child = spawn(process.execPath, [join(install, "bin/rex-effort"), ...args], {
      cwd: caller, env: { ...env, ...environment },
    });
    const deadline = setTimeout(() => child.kill("SIGKILL"), 15_000).unref();
    const stdout = [], stderr = [];
    child.stdout.on("data", data => stdout.push(data));
    child.stderr.on("data", data => stderr.push(data));
    child.stdin.on("error", () => {});
    if (input !== null) child.stdin.end(input);
    const done = once(child, "close").then(([code, signal]) => {
      const raw = Buffer.concat(stdout);
      return { code, signal, stdout: raw.toString(), stderr: Buffer.concat(stderr).toString(), raw };
    }).finally(() => {
      clearTimeout(deadline);
      running.delete(child);
    });
    running.set(child, done);
    return { child, done };
  }

  return {
    owner, requests, start, bootstrap, emptyPath, caller, home, state,
    isolation: { XDG_CONFIG_HOME: xdg, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: git },
    call: (args, options) => start(args, options).done,
    local: () => readJsonLines(localLog),
    launched: () => readJsonLines(startupLog),
    async listen() {
      t.after(await listen(socket, owner, request => requests.push(request)));
    },
    async seedPrivateQueue() {
      await shim(privateEngine, source("engine/node/bin/rex-effort-engine"));
      const config = join(home, "efforts"), effortState = join(state, "Matrix");
      await Promise.all([mkdir(config), mkdir(effortState)]);
      const selected = join(config, "Matrix.json"), stateFile = join(effortState, "state.json");
      const row = { name: "Next", status: "queued", after: "block:previous", after_name: "Previous",
        args: {}, at: "2026-01-01T00:00:00.000Z", by: null };
      await Promise.all([writeFile(selected, JSON.stringify({ session: "Matrix" })), writeFile(stateFile, JSON.stringify({ queue: [row] }))]);
      return { selected, row, readQueue: async () => JSON.parse(await readFile(stateFile, "utf8")).queue };
    },
  };
}
