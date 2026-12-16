import { readFileSync } from "node:fs";
import { help, parse, type CommandSchema } from "./arguments.ts";

export type Output =
  | { kind: "text"; text: string }
  | { kind: "progress"; text: string }
  | { kind: "json"; value: unknown; pretty?: boolean }
  | { kind: "raw"; text: string };

export interface ShellInvocation {
  command: string;
  effort: string;
  raw: string[];
  options(): Record<string, unknown> | undefined;
  stdin(): string;
  write(value: Output): void;
  /** Whether text output may carry terminal colour: stdout is a terminal and NO_COLOR is not set. */
  color?: boolean;
  withInterruption<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
export type CommandAdapter = (invocation: ShellInvocation) => Promise<number | void>;

export interface ShellStreams {
  stdin(): string;
  stdout(text: string): void;
  stderr(text: string): void;
  exit(code: number): void;
  /** stdout is a terminal that takes colour. */
  color?: boolean;
  withInterruption<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

async function interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const interrupt = () => abort.abort(Object.assign(Error("Cancelled."), { exitCode: 130 }));
  const terminate = () => abort.abort(Object.assign(Error("Cancelled."), { exitCode: 143 }));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try { return await run(abort.signal); }
  finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
  }
}

/** Colour only for a terminal that wants it: never into a pipe or a file, never with NO_COLOR set (no-color.org). */
export const terminalColor = (stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv) => !!stream.isTTY && !env.NO_COLOR;

const node: ShellStreams = {
  stdin: () => readFileSync(0, "utf8"),
  stdout: text => { process.stdout.write(text); },
  stderr: text => { process.stderr.write(text); },
  exit: code => { process.exitCode = code; },
  get color() { return terminalColor(process.stdout, process.env); },
  withInterruption: interruptible,
};

export async function runShell(argv: string[], schema: CommandSchema, adapter: CommandAdapter, streams = node): Promise<void> {
  const jsonError = argv.includes("--json");
  const write = (output: Output) => {
    if (output.kind === "progress") streams.stderr(output.text + "\n");
    else if (output.kind === "raw") streams.stdout(output.text);
    else if (output.kind === "json") streams.stdout(String(JSON.stringify(output.value, null, output.pretty ? 2 : undefined)) + "\n");
    else streams.stdout(output.text + "\n");
  };
  try {
    let effort = "";
    if (argv[0]?.startsWith("--effort=")) argv = ["-e", argv[0].slice(9), ...argv.slice(1)];
    if (argv[0]?.startsWith("-e") && !argv[0].startsWith("--") && argv[0].length > 2)
      argv = ["-e", argv[0].slice(2), ...argv.slice(1)];
    if (argv[0] === "-e" || argv[0] === "--effort") {
      if (!argv[1]) throw Error("-e needs an effort name or config path");
      effort = argv[1];
      argv = argv.slice(2);
    }
    const [command, ...raw] = argv;
    if (!command || command === "-h" || command === "--help")
      return write({ kind: "text", text: help(schema) });
    if (!Object.hasOwn(schema, command)) throw Error("unknown command: " + command);

    const before = raw.includes("--") ? raw.slice(0, raw.indexOf("--")) : raw;
    if ((command !== "supervise" || raw.length === 1) && before.some(s => s === "--help" || s === "-h")) {
      return write({ kind: "text", text: help(schema, command) });
    }

    const status = await adapter({
      command, effort, raw, stdin: streams.stdin, write, color: !!streams.color, withInterruption: streams.withInterruption,
      options: () => parse(schema, command, raw),
    });
    if (status !== undefined) streams.exit(status);
  } catch (error) {
    const problem = error as { projectLead?: unknown; message?: string; exitCode?: number };
    const description = jsonError && problem?.projectLead ? JSON.stringify(problem.projectLead) : problem?.message;
    streams.stderr(String(description) + "\n");
    streams.exit(Number.isInteger(problem?.exitCode) ? problem.exitCode! : 1);
  }
}
