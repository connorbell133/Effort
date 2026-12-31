#!/usr/bin/env node
// A scripted Rex for the hosted rehearsal: the one `rex` command stage.sh and the engine call, where the real one
// cannot be installed. `server run` holds sessions and blocks and runs each block's own command with pipes (there is
// no terminal: no window layout, no program status, no `rex terminal attach`), and every other command asks it over
// REX_SERVER's socket. The engine, the Effort app, the workers' scripts, `ask`, `done` and `send` are the real ones.
// It proves nothing about Rex itself: Terminal, Open in Rex and the harness hooks need the Mac rehearsal.
// Anything it was not written for exits 1 and is written to the state folder's unexpected.log, which the run checks.
import { spawn } from "node:child_process";
import { appendFileSync, createReadStream, mkdirSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2).filter(arg => arg !== "--autostart=false");
const option = (...names) => {
  for (const name of names) {
    const at = argv.indexOf(name);
    if (at !== -1) return argv[at + 1];
    const inline = argv.find(arg => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
  }
};
const socketPath = (option("--listen") ?? process.env.REX_SERVER ?? "").replace(/^unix:\/\//, "");
const print = value => console.log(typeof value === "string" ? value : JSON.stringify(value));
if (argv[0] === "version") print("rex 0.0.0-scripted");
else if (!socketPath) fail("REX_SERVER names no server");
else if (argv[0] === "server" && argv[1] === "run") server();
else client().catch(error => fail(error.message));

function fail(message) {
  console.error(`rex (scripted): ${message}`);
  process.exitCode = 1;
}

function server() {
  const folder = option("--state-dir");
  mkdirSync(folder, { recursive: true });
  const sessions = new Map();
  const listeners = new Set();
  let next = 0;
  const id = kind => `${kind}:${String(++next).padStart(8, "0")}`;
  const emit = (event, session, block) => {
    for (const socket of listeners) socket.write(JSON.stringify({ event, session, block }) + "\n");
  };
  const blockOf = blockId => {
    for (const session of sessions.values()) if (session.blocks.has(blockId)) return { session, block: session.blocks.get(blockId) };
    throw Error(`no block ${blockId}`);
  };
  const sessionOf = sessionId => {
    const session = sessions.get(sessionId);
    if (!session) throw Error(`no session ${sessionId}`);
    return session;
  };
  const list = () => ({ sessions: [...sessions.values()].map(({ session_id, label }) => ({ session_id, label })) });
  const process_ = block => block.exit === undefined
    ? { foreground: { pid: block.child.pid, name: "bash", cwd: block.cwd }, child: { pid: block.child.pid, name: "bash", cwd: block.cwd } }
    : { foreground: null, child: null, last_exit: { code: block.exit } };
  const metadata = block => ({ block_id: block.block_id, label: block.label, creator_name: "com.superlogical.terminal", placement: "placed" });
  // The last 40 lines are the "screen", the last 400 the scrollback.
  const screen = (block, lines = 400) => block.output.split("\n").slice(-lines).join("\n").trimEnd();
  const append = (session, block, text) => {
    block.output = (block.output + text).split("\n").slice(-400).join("\n");
    emit("terminal.title_changed", session.session_id, block.block_id);
  };
  // A negative PID is the whole process group, which the block's command leads.
  const hangUp = block => {
    if (block.exit !== undefined || !block.child.pid) return;
    try { process.kill(-block.child.pid, "SIGHUP"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  };
  const close = (session, block) => {
    session.blocks.delete(block.block_id);
    hangUp(block);
    emit("block_closed", session.session_id, block.block_id);
  };
  const methods = {
    "session.list": list,
    "session.create": ({ label }) => {
      const session = { session_id: id("session"), label, blocks: new Map() };
      sessions.set(session.session_id, session);
      emit("session_created", session.session_id);
      return { session_id: session.session_id };
    },
    "session.new_block": ({ session_id, label, options }) => {
      const session = sessionOf(session_id);
      const block = { block_id: id("block"), label, cwd: options.cwd, output: "" };
      const [command, ...args] = options.command;
      // Its own process group: closing the block or the server ends the worker's children too.
      block.child = spawn(command, args, { cwd: options.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...options.env, REX_BLOCK: block.block_id, REX_SESSION: session_id } });
      block.child.stdin.on("error", () => {});
      for (const stream of [block.child.stdout, block.child.stderr])
        stream.setEncoding("utf8").on("data", text => append(session, block, text));
      block.child.on("error", error => { block.exit = 127; append(session, block, `${error.message}\n`); });
      block.child.on("exit", (code, signal) => {
        block.exit = code ?? signal;
        emit("terminal.child_exited", session_id, block.block_id);
      });
      session.blocks.set(block.block_id, block);
      emit("block_created", session_id, block.block_id);
      return { block_id: block.block_id };
    },
    "session.list_blocks": ({ session_id }) => ({ blocks: [...sessionOf(session_id).blocks.values()].map(metadata) }),
    "session.view": ({ session_id }) => ({ session_id, windows: [...sessionOf(session_id).blocks.values()].map(({ block_id, label }) =>
      ({ window_id: block_id.replace("block", "window"), label, layers: [{ blocks: [{ block_id }] }] })) }),
    "session.set_block_label": ({ session_id, block_id, label }) => {
      blockOf(block_id).block.label = label;
      emit("block_label_changed", session_id, block_id);
      return {};
    },
    "target.resolve": ({ queries: [query] = [""], context = {} }) => {
      const sid = query || context.session_id || (context.block_id && blockOf(context.block_id).session.session_id);
      return { results: [sessions.has(sid) ? { target: { session_id: sid } } : {}] };
    },
    "block.method": ({ block_id, method, args = {} }) => {
      const { block } = blockOf(block_id);
      if (method === "process") return process_(block);
      if (method === "program_status") return { records: [] };
      if (method === "ports") return { ports: [] };
      if (method === "format") return { content: screen(block, args.scrollback === false ? 40 : 400) };
      throw Error(`no block method ${method}`);
    },
    // rex_effort/snap.lua, which the engine asks for through its link or with `rex do snap.lua`.
    snap: ({ name, sid, only, metadata_only, block, session }) => {
      if (name !== undefined) {
        let here;
        try { here = session || (block && blockOf(block).session.session_id) || undefined; } catch { /* not this server's block */ }
        if (name === "" || name.startsWith("block:")) return { sid: here, here };
        const found = [...sessions.values()].find(s => (name.startsWith("session:") ? s.session_id : s.label) === name);
        return { sid: found?.session_id, here, label: found?.label };
      }
      if (!sessions.has(sid)) return { blocks: [], gone: true };
      const blocks = [...sessions.get(sid).blocks.values()].filter(b => !only || b.block_id === only).map(b => ({
        block: metadata(b), status: { records: [] }, process: process_(b), ports: { ports: [] },
        ...(metadata_only ? {} : { screen: { content: screen(b, 40) } }),
      }));
      return only ? { blocks } : { view: methods["session.view"]({ session_id: sid }), blocks };
    },
    screen: ({ block, bytes = 65536 }) => screen(blockOf(block).block).slice(-bytes),
    type: ({ block, text }) => { blockOf(block).block.pending = (blockOf(block).block.pending ?? "") + text; return {}; },
    key: ({ block: blockId, keys }) => {
      const { block } = blockOf(blockId);
      for (const key of keys) {
        if (key !== "enter") throw Error(`no key ${key}`);
        block.child.stdin.write((block.pending ?? "") + "\n");
        block.pending = "";
      }
      return {};
    },
    "session.kill": ({ session_id }) => {
      const session = sessionOf(session_id);
      for (const block of [...session.blocks.values()]) close(session, block);
      sessions.delete(session_id);
      emit("session_destroyed", session_id);
      return {};
    },
    "block.close": ({ block }) => { const found = blockOf(block); close(found.session, found.block); return {}; },
  };
  const listener = createServer(socket => {
    socket.on("error", () => {});
    socket.on("close", () => listeners.delete(socket));
    createInterface({ input: socket }).on("line", line => {
      const { id: request, method, params = {} } = JSON.parse(line);
      if (method === "listen") { listeners.add(socket); return; }
      let reply;
      try {
        if (!Object.hasOwn(methods, method)) throw Error(`no method ${method}`);
        reply = { id: request, result: methods[method](params) };
      } catch (error) {
        if (/^no (method|block method|key)/.test(error.message)) appendFileSync(join(folder, "unexpected.log"), `${line}\n`);
        reply = { id: request, error: error.message };
      }
      socket.write(JSON.stringify(reply) + "\n");
    });
  });
  rmSync(socketPath, { force: true });
  listener.listen(socketPath);
  const stop = () => {
    for (const session of sessions.values()) for (const block of session.blocks.values()) hangUp(block);
    rmSync(socketPath, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

async function connect() {
  const socket = createConnection(socketPath);
  await new Promise((done, failed) => socket.once("connect", done).once("error", failed));
  const pending = new Map();
  const events = [];
  let n = 0, onEvent = event => events.push(event);
  createInterface({ input: socket }).on("line", line => {
    const message = JSON.parse(line);
    if (message.event) return onEvent(message);
    const { done, failed } = pending.get(message.id);
    pending.delete(message.id);
    message.error === undefined ? done(message.result) : failed(Error(message.error));
  });
  const ask = (method, params) => new Promise((done, failed) => {
    const id = ++n;
    pending.set(id, { done, failed });
    socket.write(JSON.stringify({ id, method, params }) + "\n");
  });
  return { socket, ask, listen: handler => { onEvent = handler; events.forEach(handler); socket.write('{"method":"listen"}\n'); } };
}

async function client() {
  const rex = await connect();
  const [verb, noun, ...rest] = argv;
  const block = option("-b"), sid = option("-s");
  const text = () => argv[argv.indexOf("--") + 1];
  if (verb === "do" && argv.includes("--all")) return link(rex, JSON.parse(option("--args")));
  let result;
  if (verb === "do") result = await rex.ask("snap", JSON.parse(option("--args") ?? "{}"));
  else if (verb === "api" && noun === "call") {
    const [method, params] = rest.filter((arg, i) => arg !== "-s" && rest[i - 1] !== "-s");
    result = await rex.ask(method, { ...(sid && { session_id: sid }), ...JSON.parse(params ?? "{}") });
  } else if (verb === "session" && noun === "list") result = await rex.ask("session.list");
  else if (verb === "session" && noun === "inspect") result = await rex.ask("session.view", { session_id: rest[0] });
  else if (verb === "session" && noun === "kill") result = await rex.ask("session.kill", { session_id: rest[0] });
  else if (verb === "send") result = (await rex.ask("type", { block, text: text() }), "");
  else if (verb === "send-key") result = (await rex.ask("key", { block, keys: argv.slice(argv.indexOf("-b") + 2) }), "");
  else if (verb === "capture" || (verb === "block" && noun === "capture")) result = await rex.ask("screen", { block });
  else if (verb === "block" && noun === "call") {
    const [method, args] = argv.slice(argv.indexOf("-b") + 2);
    result = await rex.ask("block.method", { block_id: block, method, args: JSON.parse(args ?? "{}") });
  } else if (verb === "block" && noun === "close") result = await rex.ask("block.close", { block: rest.at(-1) });
  else result = await rex.ask(`command ${argv.join(" ")}`);
  if (result !== "") print(result);
  rex.socket.end();
}

/** `rex do --all link.lua`: events out, requests in on the engine's FIFO (or a listener with no requests). */
function link(rex, { fifo, events_only }) {
  process.stdout.on("error", () => process.exit(0));
  rex.socket.on("close", () => process.exit(1));
  if (events_only) print({ link: "up" });
  rex.listen(event => print(events_only ? { event } : event));
  if (events_only) return;
  createInterface({ input: createReadStream(fifo) }).on("line", async line => {
    const { id, op, args, method, block, bytes } = JSON.parse(line);
    try {
      const result = op === "call" ? await rex.ask(method, args)
        : op === "block" ? await rex.ask("block.method", { block_id: block, method, args })
        : op === "screen" ? await rex.ask("screen", { block, bytes })
        : await rex.ask(op, args);
      print({ id, result });
    } catch (error) { print({ id, error: error.message }); }
  }).on("close", () => process.exit(0));
}
