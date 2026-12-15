import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once, EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { connect as connectDaemon, daemonSocket, type Conn } from "../adapters/harness/appserver.ts";
import { root, stateDir, type Bag } from "./core.ts";

export function runtimeCommand(entry: string, ...argv: string[]) {
  const paths = ["REX_EFFORT_HOME", "REX_EFFORT_STATE", "CODEX_HOME"].flatMap((k) =>
    process.env[k] !== undefined ? [k + "=" + process.env[k]] : [],
  );
  if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === "1") paths.push("ELECTRON_RUN_AS_NODE=1");
  const cmd = [process.execPath, entry, ...argv];
  return paths.length ? ["/usr/bin/env", ...paths, ...cmd] : cmd;
}
const argvPrefix = "argv-";
/** Endpoint security can SIGKILL a Node process whose one argument is long (a kickoff prompt), so the harness argv
 *  reaches the supervisor in a private file it deletes once read. A block that never started leaves its file: drop
 *  those after a day. */
export function supervisorCommand(argv: string[], effort?: string, hold?: Bag | null) {
  const parent = join(stateDir, ".supervisor-argv");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(parent)) {
    const dir = join(parent, name);
    if (Date.now() - (statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 86_400_000) rmSync(dir, { recursive: true, force: true });
  }
  const file = join(mkdtempSync(join(parent, argvPrefix)), "argv.json");
  writeFileSync(file, JSON.stringify(argv), { mode: 0o600 });
  if (hold) writeFileSync(join(dirname(file), "hold.json"), JSON.stringify(hold), { mode: 0o600 });
  return runtimeCommand(fileURLToPath(new URL("./supervisor.ts", import.meta.url)), ...(effort ? ["--effort", effort] : []), "--argv-file", file);
}
/** Reads and removes an argv file written by supervisorCommand. */
export function takeArgv(file: string): string[] {
  const dir = dirname(file);
  if (!basename(dir).startsWith(argvPrefix) || basename(dirname(dir)) !== ".supervisor-argv") throw Error("not a supervisor argv file: " + file);
  try {
    const argv = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === "string")) throw Error("expected an argv list in " + file);
    return argv;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/**
 * Subscribes to a thread in the Codex daemon, loading it with `hold.config` when it is not loaded, until closed. Codex
 * reloads a thread no client holds with the resuming TUI's own config, which has none of rex-effort's edit hooks.
 */
export async function holdThread(hold: Bag): Promise<Conn | null> {
  const c = await connectDaemon(daemonSocket(homedir()), 5000);
  try {
    await c?.request("thread/resume", { threadId: hold.thread, excludeTurns: true, config: hold.config });
    return c;
  } catch {
    c?.close();
    return null;
  }
}
/** The Codex thread a supervisorCommand asked to hold, read before takeArgv removes its folder. */
export function readHold(argvFile: string): Bag | undefined {
  const file = join(dirname(argvFile), "hold.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}
export function address(bid: string, create = false) {
  if (!/^block:[\w-]{1,64}$/.test(bid)) throw Error("expected a Rex block ID");
  const uid = process.getuid!(),
    dir = "/tmp/rex-effort-" + uid;
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o077)
    throw Error(dir + " must be a private directory owned by this user");
  return join(dir, bid);
}

/** Buffered JSON lines. A peer can send its next decision together with its previous reply. */
class Channel {
  socket: Socket;
  private buffer = Buffer.alloc(0);
  private lines: unknown[] = [];
  private closed = false;
  private wake?: () => void;
  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (data: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      for (;;) {
        const index = this.buffer.indexOf(10);
        if (index < 0) break;
        if (index > 2 * 1024 * 1024) return socket.destroy();
        try {
          this.lines.push(JSON.parse(this.buffer.subarray(0, index).toString()));
        } catch {
          return socket.destroy();
        }
        this.buffer = this.buffer.subarray(index + 1);
      }
      if (this.buffer.length > 2 * 1024 * 1024 || this.lines.length > 8) socket.destroy();
      this.wake?.();
    });
    const end = () => {
      this.closed = true;
      this.wake?.();
    };
    socket.on("end", end).on("close", end).on("error", end);
  }
  send(data: unknown) {
    if (!this.closed) this.socket.write(JSON.stringify(data) + "\n");
  }
  async receive(ms?: number): Promise<any> {
    if (!this.lines.length && !this.closed) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        if (ms !== undefined) timer = setTimeout(resolve, ms);
      });
      clearTimeout(timer);
      this.wake = undefined;
    }
    if (!this.lines.length) throw Error("supervisor connection closed or timed out");
    return this.lines.shift();
  }
}
async function connect(bid: string) {
  const socket = createConnection(address(bid)),
    peer = new Channel(socket);
  try {
    await once(socket, "connect");
    return peer;
  } catch (e) {
    socket.destroy();
    throw e;
  }
}
export async function running(bid: string): Promise<boolean | null> {
  try {
    const peer = await connect(bid);
    try {
      peer.send("status");
      const result = await peer.receive(10_000);
      return !!result.running;
    } finally {
      peer.socket.end();
    }
  } catch (err) {
    if (["ENOENT", "ECONNREFUSED"].includes((err as NodeJS.ErrnoException).code || "")) return null;
    throw err;
  }
}
type Decision = [string, string];
export async function replace(
  bid: string,
  argv: string[],
  verify: () => Promise<boolean>,
  commit?: () => void,
  decision?: Decision,
) {
  if (!!commit !== !!decision) throw Error("commit and decision are used together");
  const peer = await connect(bid);
  try {
    peer.send({ argv, decision });
    const trial = await peer.receive(10_000);
    if (!trial.started) throw Error(trial.error || "could not start harness");
    let ok = false;
    try {
      ok = await verify();
      if (ok && commit) {
        ok = false;
        peer.send("prepare");
        if (!(await peer.receive(10_000)).prepared) throw Error("new harness exited before commit");
        commit();
        ok = true;
      }
    } finally {
      peer.send(ok ? "commit" : "rollback");
      const result = await peer.receive(10_000);
      if (ok && !result.committed) throw Error(result.error || "new harness exited or failed its startup check");
    }
    if (!ok) throw Error("new harness exited or failed its startup check");
  } finally {
    peer.socket.end();
  }
}

// Node exposes neither tcsetpgrp nor stopped-child wait statuses. The helper owns waitpid
// for one harness; the harness still reads and writes Rex's original terminal directly.
const nativeStatus = "${^CHILD_ERROR_NATIVE}";
const jobControl = String.raw`
use POSIX qw(:sys_wait_h);
open(my $events, ">&=3") or die $!;
select((select($events), $|=1)[0]);
$SIG{TTOU}="IGNORE";
my $child=fork(); defined $child or die $!;
if (!$child) {
    close $events;
    POSIX::setpgid(0,0)==0 or die "setpgid: $!";
    POSIX::tcsetpgrp(0,$$)==0 or die "tcsetpgrp: $!";
    for (qw(TTOU TTIN TSTP INT QUIT HUP TERM)) { $SIG{$_}="DEFAULT"; }
    exec {$ARGV[0]} @ARGV; die "exec: $!";
}
print $events "$child\n";
while (waitpid($child,WUNTRACED)>0) {
    if (WIFSTOPPED(${nativeStatus})) { print $events "stopped\n"; next; }
    last;
}
`;
class Job extends EventEmitter {
  pid = 0;
  stopped = false;
  dead = false;
  signal(sig: NodeJS.Signals) {
    if (!this.pid || this.dead) return;
    try {
      process.kill(-this.pid, sig);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  }
  async stop() {
    if (this.dead || this.stopped) return;
    this.signal("SIGSTOP");
    await once(this, "change");
  }
  resume() {
    this.stopped = false;
    this.signal("SIGCONT");
    this.signal("SIGWINCH");
  }
  async end() {
    if (this.dead) return;
    this.signal("SIGCONT");
    this.signal("SIGTERM");
    const timer = setTimeout(() => this.signal("SIGKILL"), 2000);
    try {
      await once(this, "dead");
    } finally {
      clearTimeout(timer);
    }
  }
}
/** Put the guard in front of Git for supervised harnesses, including their child shells. */
export function guardedGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!env.REX_BLOCK) return env;
  const shim = join(root, "bin", "rex-effort-guard");
  const original = (env.PATH || "/usr/bin:/bin").split(delimiter).filter((dir) => dir !== shim);
  return { ...env, REX_EFFORT_GIT_PATH: original.join(delimiter), PATH: [shim, ...original].join(delimiter) };
}

async function startJob(argv: string[], effort?: string) {
  const job = new Job();
  const env: NodeJS.ProcessEnv = { ...process.env, REX_EFFORT_NODE: process.execPath };
  // Rex assigns the block at spawn. Bind it here so an early SessionStart hook can
  // register without waiting for session.create to return or asking Rex to rediscover it.
  if (effort) env.REX_EFFORT_HOOK_TARGET = JSON.stringify({ effort, block: env.REX_BLOCK });
  else delete env.REX_EFFORT_HOOK_TARGET;
  // The flag starts our Node engine inside Electron. Descendant harness tools may
  // launch their own Electron GUI and must receive their ordinary environment.
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn("/usr/bin/perl", ["-e", jobControl, "--", ...argv], {
    env: guardedGitEnv(env),
    stdio: ["inherit", "inherit", "inherit", "pipe"],
  });
  const report = createInterface({ input: child.stdio[3] as Readable });
  const ready = new Promise<void>((resolve, reject) => {
    report.on("line", (s) => {
      if (s === "stopped") {
        job.stopped = true;
        job.emit("change");
      } else if (/^\d+$/.test(s)) {
        job.pid = Number(s);
        resolve();
      }
    });
    child.once("error", reject);
    child.once("exit", () => {
      job.dead = true;
      job.emit("dead");
      job.emit("change");
      if (!job.pid) reject(Error("could not start harness"));
    });
  });
  await ready;
  // The waiter reports the PID just after fork. Do not tell a switch client that
  // startup succeeded until the child has acquired the foreground process group.
  for (let i = 0; i < 100 && !job.dead; i++) {
    if (Number(terminal("print POSIX::tcgetpgrp(0)")) === job.pid) break;
    await sleep(5);
  }
  return job;
}
function terminal(code: string, ...args: string[]) {
  const r = spawnSync("/usr/bin/perl", ["-MPOSIX", "-e", '$SIG{TTOU}="IGNORE"; ' + code, "--", ...args], {
    stdio: ["inherit", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (r.status !== 0) throw Error(r.stderr.trim() || "terminal unavailable");
  return r.stdout.trim();
}
function modes(...args: string[]) {
  return terminal('exec "/bin/stty", @ARGV; die $!', ...args);
}
function foreground(pgid: number, attrs: string) {
  terminal('POSIX::tcsetpgrp(0,shift)==0 or die $!; exec "/bin/stty", @ARGV; die $!', String(pgid), attrs);
}
export function executable(cmd: string, cwd = process.cwd()) {
  const dirs = cmd.includes("/") ? [""] : (process.env.PATH || "").split(delimiter);
  return dirs.some(dir => {
    const p = resolve(cwd, dir, cmd);
    try {
      accessSync(p, constants.X_OK);
      return !lstatSync(p).isDirectory();
    } catch {
      return false;
    }
  });
}

export const harnessExitedNotice = "Harness exited. Press Enter to restart it, or use rex-effort switch.";

export async function supervise(argv: string[], effort?: string, hold?: Bag) {
  if (!argv.length) throw Error("usage: rex-effort supervise -- COMMAND [ARG ...]");
  const bid = process.env.REX_BLOCK || "",
    path = address(bid, true),
    myGroup = Number(terminal("print getpgrp(0)")),
    base = modes("-g");
  let active: Job | undefined,
    trial: Job | undefined,
    paused = "",
    switching = false,
    exiting = false,
    held: Conn | null = null;
  const peers = new Set<Channel>();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  function exit() {
    exiting = true;
    for (const p of peers) p.socket.destroy();
    finish();
  }
  async function start(args: string[]) {
    process.stdin.pause();
    foreground(myGroup, base);
    const job = await startJob(args, effort);
    job.on("change", () => {
      if (job === active && !switching && !exiting) offerInput();
    });
    return job;
  }
  function offerInput() {
    if (active?.dead) {
      active = undefined;
      paused = "";
    } else if (active?.stopped && !paused) paused = modes("-g");
    if (active && !paused) return;
    foreground(myGroup, base);
    console.log(
      active
        ? "\rHarness suspended. Press Enter to resume."
        : "\r" + harnessExitedNotice,
    );
    process.stdin.resume();
  }
  async function resume(job: Job, attrs: string, redraw = false) {
    foreground(job.pid, attrs);
    job.resume();
    if (!redraw) return;
    const [rows, cols] = modes("size").split(/\s+/).map(Number);
    if (rows > 1 && cols > 1) {
      modes("cols", String(cols - 1));
      await sleep(80);
      if (modes("size") === rows + " " + (cols - 1)) modes("cols", String(cols));
    }
  }
  async function input() {
    if (switching || exiting) return;
    switching = true;
    process.stdin.pause();
    try {
      if (active && paused) {
        await resume(active, paused);
        paused = "";
      } else if (!active) active = await start(argv);
    } catch (e) {
      console.error((e as Error).message);
    } finally {
      switching = false;
      if (!exiting) offerInput();
    }
  }
  async function change(peer: Channel, request: Bag | string[]) {
    const args = Array.isArray(request) ? request : request?.argv,
      decision = Array.isArray(request) ? null : request?.decision;
    if (!Array.isArray(args) || !args.length || !args.every((v) => typeof v === "string" && !v.includes("\0")))
      throw Error("expected an argv list");
    if (
      decision != null &&
      !(
        Array.isArray(decision) &&
        decision.length === 2 &&
        decision.every((v) => typeof v === "string" && v) &&
        isAbsolute(decision[0])
      )
    )
      throw Error("expected a state path and generation");
    if (!executable(args[0])) throw Error("cannot execute " + args[0]);
    const old = active,
      before = modes("-g");
    let committed = false;
    try {
      if (!paused) await old?.stop();
      trial = await start(args);
      peer.send({ started: true });
      const answer = await peer.receive(60_000).catch(() => null);
      if (answer === (decision ? "prepare" : "commit")) {
        await trial.stop();
        const alive = !trial.dead;
        if (decision) {
          peer.send({ prepared: alive });
          await peer.receive().catch(() => null);
          try {
            committed = alive && JSON.parse(readFileSync(decision[0], "utf8")).generation?.[bid] === decision[1];
          } catch {
            committed = false;
          }
        } else committed = alive;
      }
      if (committed) {
        const after = modes("-g");
        if (old && !old.dead) foreground(old.pid, before);
        await old?.end();
        active = trial;
        argv = args;
        paused = "";
        await resume(trial, after, true);
      }
    } finally {
      if (!committed) {
        await trial?.end();
        active = old;
        if (!exiting && old && !old.dead && !paused) await resume(old, before, !!trial);
      }
      trial = undefined;
    }
    peer.send({ committed });
  }
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const peer = new Channel(socket);
    peers.add(peer);
    void (async () => {
      try {
        const request = await peer.receive(10_000);
        if (request === "status") peer.send({ running: !!(trial || active) && !(trial || active)!.dead });
        else if (switching) peer.send({ error: "another switch is in progress" });
        else {
          switching = true;
          try {
            await change(peer, request);
          } finally {
            switching = false;
            if (!exiting) offerInput();
          }
        }
      } catch (e) {
        peer.send({ error: (e as Error).message });
      } finally {
        peers.delete(peer);
        socket.end();
      }
    })();
  });
  if (lstatSync(path, { throwIfNoEntry: false })) {
    if ((await running(bid)) !== null) throw Error("this block already has a supervisor");
    unlinkSync(path);
  }
  const ignore = () => {};
  const ignored = ["SIGTTOU", "SIGTTIN", "SIGTSTP", "SIGINT", "SIGQUIT"] as const;
  for (const sig of ignored) process.on(sig, ignore);
  process.on("SIGHUP", exit).on("SIGTERM", exit);
  process.stdin.on("end", exit).on("data", input).pause();
  try {
    // Claim the block before giving a new harness the terminal. A simultaneous
    // second supervisor must fail to bind before it can disturb the existing job.
    switching = true;
    server.listen(path);
    await once(server, "listening");
    held = hold ? await holdThread(hold) : null;
    active = await start(argv);
    switching = false;
    offerInput();
    await finished;
  } finally {
    exiting = true;
    for (const p of peers) p.socket.destroy();
    await Promise.all([trial?.end(), active?.end()]);
    held?.close();
    server.close();
    process.stdin.off("data", input).off("end", exit).pause();
    for (const sig of ignored) process.off(sig, ignore);
    process.off("SIGHUP", exit).off("SIGTERM", exit);
  }
}
/** The executable and the original direct helper entry point share the private argv-file format. */
export function supervisorMain(input: string[]) {
  const args = [...input];
  const effort = args[0] === "--effort" ? args.splice(0, 2)[1] : undefined;
  const hold = args[0] === "--argv-file" ? readHold(args[1]!) : undefined;
  return supervise(args[0] === "--argv-file" ? takeArgv(args[1]!) : args[0] === "--" ? args.slice(1) : args, effort, hold);
}

if (import.meta.main) {
  try {
    await supervisorMain(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
