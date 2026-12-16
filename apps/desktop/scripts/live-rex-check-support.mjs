// The testable parts of live-rex-check.mjs: the wrapper and shim it writes, how it reads their logs and the desktop's
// output, and how it judges what the desktop and browser answered while the engine was down. Kept apart so `node --test` covers them without Rex.

import { appendFileSync } from "node:fs";

const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";

/**
 * Rex commands only the engine may run. The Setup probe's `rex session list` and opening a block in Rex stay native
 * (EFT-203), so they are reported, not failed.
 */
export const FORBIDDEN_REX = [/^capture\b/, /^events\b/];

/**
 * The engine executable the desktop is given (REX_EFFORT_ENGINE_EXECUTABLE). It logs every invocation with its parent,
 * turns `serve --connect` into `serve --connect-only` while `down` exists, so the desktop's reconnect cannot start a
 * new owner, and otherwise runs the real engine with the shim directory taken off PATH.
 */
export function engineWrapper({ log, down, runtime, entry, electron, shimDir }) {
  const run = [electron ? "ELECTRON_RUN_AS_NODE=1" : "", "exec", quote(runtime), entry ? quote(entry) : "", '"$@"']
    .filter(Boolean).join(" ");
  return `#!/bin/sh
# Written by live-rex-check.mjs.
parent=$(ps -o command= -p "$PPID" 2>/dev/null | head -c 200 | tr '\\t\\n' '  ')
args=$(printf '%s ' "$@" | head -c 400 | tr '\\t\\n' '  ')
printf '%s\\t%s\\t%s\\t%s\\n' "$(date +%s)" "$PPID" "$parent" "$args" >> ${quote(log)}
if [ "$1" = serve ] && [ "$2" = --connect ] && [ -e ${quote(down)} ]; then
  shift 2
  set -- serve --connect-only "$@"
fi
PATH=$(printf '%s' "$PATH" | tr ':' '\\n' | grep -vxF ${quote(shimDir)} | paste -sd: -)
export PATH
unset REX_EFFORT_ENGINE_EXECUTABLE
${run}
`;
}

/** A `rex` first on the desktop's PATH: it logs each call with its parent, then runs the real Rex CLI. */
export function rexShim({ log, realRex }) {
  return `#!/bin/sh
# Written by live-rex-check.mjs.
parent=$(ps -o command= -p "$PPID" 2>/dev/null | head -c 200 | tr '\\t\\n' '  ')
args=$(printf '%s ' "$@" | head -c 400 | tr '\\t\\n' '  ')
printf '%s\\t%s\\t%s\\t%s\\n' "$(date +%s)" "$PPID" "$parent" "$args" >> ${quote(log)}
${realRex ? `exec ${quote(realRex)} "$@"` : 'echo "live-rex-check: no Rex CLI found" >&2\nexit 127'}
`;
}

/** The lines a wrapper or shim wrote: when, the parent pid and command, and the arguments. */
export function parseInvocations(text) {
  return text.split("\n").filter(Boolean).map(line => {
    const [at, ppid, parent, args = ""] = line.split("\t");
    return { at: Number(at), ppid: Number(ppid), parent, args: args.trim() };
  });
}

/** A private helper is any engine command other than the relay (`serve ...`): desktop-read, desktop-config, ... */
export const isHelper = call => !/^serve\b/.test(call.args);

/**
 * Processes that must not exist while the engine is down, from `ps -axo pid=,ppid=,command=` lines. `ours` marks one
 * whose ancestry includes a pid in `roots` (the check's desktop and gateway); any other is another client's, such as an
 * older gateway still running, and `ancestry` names its parents.
 */
export function forbiddenProcesses(psText, roots = []) {
  const rows = new Map();
  for (const line of psText.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) rows.set(Number(match[1]), { ppid: Number(match[2]), command: match[3] });
  }
  const lineage = pid => {
    const chain = [];
    for (let at = rows.get(pid)?.ppid; at && at !== 1 && rows.has(at) && chain.length < 20; at = rows.get(at).ppid)
      chain.push(at);
    return chain;
  };
  return [...rows].flatMap(([pid, { ppid, command }]) => {
    const rex = /(^|\/)rex (capture|events)\b/.test(command);
    const helper = /rex-effort-engine["']? (desktop-(read|config|workflow|hosts)|harness-read)\b/.test(command);
    if (!rex && !helper) return [];
    const chain = lineage(pid);
    return [{
      pid, ppid, command: command.slice(0, 300), ours: chain.some(parent => roots.includes(parent)),
      ancestry: chain.slice(0, 3).map(parent => `${parent} ${rows.get(parent).command.slice(0, 120)}`),
    }];
  });
}

/**
 * Errors that mean the client itself is gone (the desktop's window or process, or the HTTP server behind a bridge), not
 * that it refused. Playwright says "Target page, context or browser has been closed" for a closed Electron app, and
 * fetch says "fetch failed" when nothing listens on the bridge's port. Neither is the engine's answer. An engine socket
 * error (serve.sock) is the engine's, so only a refused TCP port on 127.0.0.1 counts.
 */
export function clientGone(error) {
  return /\bthe desktop closed\b|Target (page, context or browser has been closed|closed)|browser has been closed|fetch failed|ECONNREFUSED 127\.0\.0\.1:/i
    .test(String(error?.message ?? error ?? ""));
}

/** How the desktop's process ended, from its `exit` event: "exit code 1" or "signal SIGTERM". */
export function describeExit({ code, signal }) {
  return signal ? `signal ${signal}` : `exit code ${code}`;
}

/**
 * Why a desktop that closed by itself went away, as far as its exit says. A Quit (Cmd+Q, the app switcher, the Dock or a
 * Quit AppleEvent) ends Electron with exit code 0, so code 0 means something quit it, not that it crashed.
 */
export function explainExit({ code, signal }) {
  if (signal) return `it was killed by ${signal}`;
  if (code === 0) return "it was quit (exit code 0: Cmd+Q, the app switcher, the Dock or a Quit AppleEvent), not a crash";
  return `it failed with exit code ${code}`;
}

/**
 * Lines for desktop.log from one chunk of the desktop's output: each line with the time and the stream it came from.
 * `partial` carries an unfinished last line to the next chunk.
 */
export function stampOutput(stream, chunk, partial = "", at = new Date()) {
  const text = partial + String(chunk);
  const lines = text.split("\n");
  const rest = lines.pop();
  const time = at.toISOString();
  return { lines: lines.map(line => `${time} ${stream} ${line}\n`).join(""), partial: rest };
}

/**
 * What happened to one action while the engine was down. `ok` means it failed cleanly: an error that names the engine,
 * or a burst receipt that says it was not sent. Anything that succeeded, or a burst whose fate is uncertain, is not ok.
 */
export function judgeRefusal(kind, outcome) {
  if (outcome.timedOut) return { ok: false, why: "no answer within the time limit" };
  if (outcome.error && clientGone(outcome.error)) return { ok: false, why: "the client did not answer: " + outcome.error };
  if (kind === "burst") {
    const receipt = outcome.value;
    if (outcome.error) return { ok: true, why: "refused: " + outcome.error };
    if (receipt && typeof receipt === "object" && receipt.phase === "failed") return { ok: true, why: "not sent: " + receipt.message };
    return { ok: false, why: "expected a failed receipt, got " + JSON.stringify(receipt)?.slice(0, 200) };
  }
  if (outcome.error) return { ok: true, why: "refused: " + outcome.error };
  return { ok: false, why: "expected a refusal, got " + JSON.stringify(outcome.value ?? null).slice(0, 200) };
}

/**
 * The findings for the down window, one line per distinct finding with its count. Every entry is a failure. Processes
 * outside the check's own desktop and gateway are left to the caller to report.
 */
export function downFindings({ engineCalls, rexCalls, processes, desktopPid }) {
  const counts = new Map();
  const add = text => counts.set(text, (counts.get(text) ?? 0) + 1);
  for (const call of engineCalls.filter(isHelper)) add(`private engine helper ran: ${call.args} (from ${call.parent || call.ppid})`);
  for (const call of rexCalls.filter(call => call.ppid === desktopPid && FORBIDDEN_REX.some(re => re.test(call.args))))
    add(`desktop ran rex ${call.args}`);
  const seen = new Set();
  for (const process of processes.filter(row => row.ours !== false)) {
    if (seen.has(process.pid)) continue;
    seen.add(process.pid);
    add(`process running while the engine was down: ${process.command}`);
  }
  return [...counts].map(([text, count]) => count > 1 ? `${text} (x${count})` : text);
}

/**
 * Effort app windows still open, from `ps` lines: the installed app, and a desktop run from a checkout (`electron-vite
 * preview` or `dev`), which is Electron from apps/desktop's node_modules. A checkout's desktop is called "Electron" in
 * the app switcher and the Dock, as the check's own desktop is, so with one open, quitting "Electron" can quit the
 * check's desktop instead. The same executables also run as Node for block supervisors and engine helpers
 * (`Effort <entry> ...`); those stay running after the app quits and start no engine, so they do not count.
 */
export function openEffortApps(psText) {
  return psText.split("\n").filter(line => {
    const match = /\/Effort\.app\/Contents\/MacOS\/Effort(?:\s+(\S+))?\s*/.exec(line)
      ?? (/\/apps\/desktop\//.test(line) ? /\/Electron\.app\/Contents\/MacOS\/Electron(?:\s+(\S+))?\s*$/.exec(line.trimEnd()) ?? /\/Electron\.app\/Contents\/MacOS\/Electron(?:\s+(\S+))?\s/.exec(line) : null);
    if (!match) return false;
    const first = match[1];
    return !first || !/(\.(ts|js|mjs|cjs)|\/rex-effort(-engine)?)$/.test(first);
  }).map(line => line.trim());
}

/** Whether an engine answer says it is only busy for now ("The engine is busy running commands"). */
export const isBusy = error => /\bbusy\b/i.test(String(error?.message ?? error ?? ""));

export function parseArgs(argv) {
  const options = { downSeconds: 10, launch: false, gateway: undefined, app: undefined, effort: undefined, out: undefined, block: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw Error(`${arg} needs a value`);
      return next;
    };
    if (arg === "--effort") options.effort = value();
    else if (arg === "--block") options.block = value();
    else if (arg === "--app") options.app = value();
    else if (arg === "--gateway") options.gateway = value();
    else if (arg === "--no-gateway") options.gateway = false;
    else if (arg === "--out") options.out = value();
    else if (arg === "--down-seconds") {
      options.downSeconds = Number(value());
      if (!Number.isFinite(options.downSeconds) || options.downSeconds < 6) throw Error("--down-seconds must be at least 6");
    } else if (arg === "--launch") options.launch = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw Error(`Unknown option ${arg}`);
  }
  return options;
}

/**
 * Write the desktop's stdout and stderr to desktop.log, one stamped line each, and its exit. `gone()` answers why the
 * desktop is gone once its process has exited before the check closed it, else null.
 */
export function watchDesktop(child, file) {
  const state = { exit: null, closing: false };
  const partial = { stdout: "", stderr: "" };
  const write = text => { try { appendFileSync(file, text); } catch {} };
  write(`${new Date().toISOString()} START pid ${child.pid}\n`);
  for (const stream of ["stdout", "stderr"]) {
    child[stream]?.on("data", chunk => {
      const out = stampOutput(stream, chunk, partial[stream]);
      partial[stream] = out.partial;
      write(out.lines);
    });
  }
  const exited = new Promise(done => child.once("exit", (code, signal) => {
    for (const stream of ["stdout", "stderr"]) if (partial[stream]) write(stampOutput(stream, "\n", partial[stream]).lines);
    state.exit = { code, signal, at: new Date().toISOString(), byCheck: state.closing };
    write(`${state.exit.at} EXIT ${describeExit(state.exit)}${state.closing ? " (the check closed it)" : ""}\n`);
    done(state.exit);
  }));
  return {
    state,
    exited,
    gone: () => state.exit && !state.exit.byCheck
      ? `the desktop closed at ${state.exit.at.slice(11, 19)}: ${explainExit(state.exit)}; see desktop.log` : null,
  };
}
