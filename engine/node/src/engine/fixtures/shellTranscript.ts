import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export type Transcript = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };
type Options = { stdin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number };
const entry = process.env.EFFORT_SHELL_BASELINE_ENTRY ?? fileURLToPath(new URL("../../../../../bin/rex-effort", import.meta.url));

/** The subprocess boundary remains the public executable when its implementation moves. */
export function shellHome(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "effort-shell-")));
  const config = join(home, "config"), state = join(home, "state"), cwd = join(home, "checkout");
  const tools = join(home, "bin");
  for (const dir of [tools, cwd, join(config, "efforts"), join(state, "Fixture")]) mkdirSync(dir, { recursive: true });
  symlinkSync(process.execPath, join(tools, "node"));
  writeFileSync(join(tools, "rex"), Buffer.from(
    "\x23!/usr/bin/env node\n" + fixtureRex,
  ), { mode: 0o700 });

  const env = { HOME: home, LANG: "C", TZ: "UTC", PATH: tools + ":/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: home, REX_EFFORT_HOME: config, REX_EFFORT_STATE: state };
  const running = new Set<ReturnType<typeof start>>();
  t.after(async () => {
    for (const run of running) run.child.kill("SIGKILL");
    await Promise.allSettled([...running].map(run => run.done));
    rmSync(home, { recursive: true, force: true });
  });
  function start(args: string[], options: Options = {}) {
    const child = spawn(process.execPath, [entry, ...args], { cwd, env: { ...env, ...options.env } });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.setEncoding("utf8").on("data", text => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
    child.stdin.on("error", () => {}); // an early parse error can exit before reading stdin
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeoutMs ?? 10_000).unref();
    const done = new Promise<Transcript>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (timedOut) reject(Error("Timed out: " + JSON.stringify({ args, stdout, stderr })));
        else resolve({ code, signal, stdout, stderr });
      });
    }).finally(() => { clearTimeout(timer); running.delete(result); });
    const result = { child, done, stdout: () => stdout, stderr: () => stderr };
    running.add(result);
    child.stdin.end(options.stdin);
    return result;
  }
  return { home, config, state, cwd, start, run: (args: string[], opts?: Options) => start(args, opts).done };
}

export async function observed(check: () => boolean, description: string) {
  const deadline = Date.now() + 7000;
  while (!check()) {
    if (Date.now() >= deadline) throw Error("Timed out waiting for " + description);
    await delay(20);
  }
}

export async function interruptAfter(
  run: ReturnType<ReturnType<typeof shellHome>["start"]>, fileOrProgress: string | RegExp,
) {
  const ready = await Promise.race([
    observed(() => typeof fileOrProgress === "string" ? existsSync(fileOrProgress) : fileOrProgress.test(run.stderr()),
      "the child to reach its interrupt point").then(() => true),
    run.done.then(() => false),
  ]);
  if (!ready) throw Error("The child exited before reaching its interrupt point: " + JSON.stringify(await run.done));
  run.child.kill("SIGINT");
  return run.done;
}

const fixtureRex = "const fs = require(\"node:fs\");\nconst path = require(\"node:path\");\nconst readline = require(\"node:readline\");\nconst args = process.argv.slice(2);\nconst home = process.env.HOME;\nconst cwd = path.join(home, \"checkout\");\nconst session = \"session:fixture\";\nconst blocks = [[\"Worker\", \"worker\", \"working\"], [\"Holder\", \"holder\", \"idle\"]].map(([label, id, state]) => ({\n  block: { block_id: \"block:\" + id, creator_name: \"com.superlogical.terminal\", label, placement: \"detached\" },\n  status: { records: [{ app: \"claude\", state, updated_at: \"2026-01-01T00:00:00Z\" }] },\n  process: { foreground: { cwd, name: \"claude\" } },\n  screen: { content: \"\" },\n}));\nconst sessions = { sessions: [{ session_id: session, label: \"Fixture\" }] };\nconst snapshot = query => {\n  if (query.name !== undefined) return query.name === \"Ghost\" ? {} : { sid: session, here: session };\n  return { view: { windows: [] }, blocks: query.only ? blocks.filter(b => b.block.block_id === query.only) : blocks };\n};\nconst reply = value => console.log(JSON.stringify(value));\nif (args[0] === \"do\" && args.includes(\"--all\")) {\n  const { fifo } = JSON.parse(args.at(-1));\n  readline.createInterface({ input: fs.createReadStream(fifo) }).on(\"line\", line => {\n    const q = JSON.parse(line);\n    if (q.method === \"session.list\") fs.writeFileSync(path.join(home, \"host-observed\"), \"\");\n    const result = q.op === \"snap\" ? snapshot(q.args) : q.method === \"session.list\" ? sessions : {};\n    reply({ id: q.id, result });\n  });\n} else if (args[0] === \"do\") {\n  const q = JSON.parse(args.at(-1));\n  if (q.sid) fs.writeFileSync(path.join(home, \"direct-observed\"), \"\");\n  reply(snapshot(q));\n} else if (args[0] === \"session\" && args[1] === \"list\") reply(sessions);\nelse if (args[0] === \"api\" && args.includes(\"session.list_blocks\")) reply({ blocks: blocks.map(b => b.block) });\nelse { console.error(\"unexpected Rex fixture call\", args); process.exitCode = 1; }\n";
