// Private local stdio helper for the native Setup page. Deliberately independent of the
// Electron main process, public gateway handlers and credential/Terminal operations.
import type { Readable, Writable } from "node:stream";
import { githubItems, loginPath, runProbe, type RunProbe } from "../../../../packages/gateway/src/setupProbes.ts";

export const PROTOCOL = 1;
export const ANSWER = "@effort-setup ";
export const MAX_LINE = 1024;
// Login PATH discovery (10s) plus three probes (5s each), with room for scheduling.
export const READ_TIMEOUT_MS = 30_000;

type Dependencies = {
  prepare: () => Promise<void>;
  run: RunProbe;
  host?: string;
};

type CliState = "ready" | "missing" | "unknown";
type AuthState = "ready" | "attention" | "unknown";
export type GithubReadiness = {
  cli: { state: CliState; version: string | null };
  authentication: AuthState;
};

type ErrorCode = "invalid-request" | "unsupported-version" | "unsupported-operation"
  | "not-negotiated" | "already-checked" | "timeout" | "unavailable";
type Answer =
  | { id: number; ok: { protocol: number; ops: readonly string[] } | GithubReadiness }
  | { id: number | null; error: ErrorCode };

// Only a bounded numeric version, states and request IDs cross the boundary. The CLI
// may include logins, tokens, error messages or other account details in its output.
async function readGithub(deps: Dependencies, run: RunProbe): Promise<GithubReadiness> {
  const [tool, auth] = await githubItems(run, deps.host);
  const state: CliState = tool.state === "ready" || tool.state === "missing" ? tool.state : "unknown";
  const version = state === "ready"
    ? tool.evidence?.match(/^v\d{1,6}\.\d{1,6}(?:\.\d{1,6})?(?=$|[-+])/)?.[0] ?? null
    : null;
  const authentication: AuthState = auth.state === "ready" || auth.state === "attention" ? auth.state : "unknown";
  return { cli: { state, version }, authentication };
}

/** One process negotiates and runs at most one explicit account check. */
export function createHandler(deps: Dependencies) {
  let negotiated = false;
  let checked = false;
  return async (request: unknown): Promise<Answer> => {
    const r = request as Record<string, unknown> | null;
    const id = r && typeof r === "object" && Number.isSafeInteger(r.id) && (r.id as number) > 0
      ? r.id as number : null;
    if (id === null) return { id, error: "invalid-request" };
    if (Object.keys(r!).some(key => !["id", "op", "protocol"].includes(key))) {
      return { id, error: "invalid-request" };
    }
    if (r!.protocol !== PROTOCOL) return { id, error: "unsupported-version" };
    if (r!.op === "hello") {
      negotiated = true;
      return { id, ok: { protocol: PROTOCOL, ops: ["hello", "github"] } };
    }
    if (r!.op !== "github") return { id, error: "unsupported-operation" };
    if (!negotiated) return { id, error: "not-negotiated" };
    if (checked) return { id, error: "already-checked" };
    checked = true;

    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Answer>(resolve => {
      timer = setTimeout(() => {
        expired = true;
        resolve({ id, error: "timeout" });
      }, READ_TIMEOUT_MS);
    });
    // Do not dispatch another subprocess if a previous operation outlives the overall
    // deadline. The existing runner independently bounds each subprocess to five seconds.
    const run: RunProbe = (cmd, args) => {
      if (expired) return Promise.reject(new Error("expired"));
      return deps.run(cmd, args);
    };
    const read = async (): Promise<Answer> => {
      try {
        await deps.prepare();
        return { id, ok: await readGithub(deps, run) };
      } catch {
        return { id, error: "unavailable" };
      }
    };
    try {
      return await Promise.race([read(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Bounded newline framing, dropping an overlong line through its terminator. */
export function serve(input: Readable, output: Writable, deps: Dependencies) {
  const handle = createHandler(deps);
  let held = "";
  let skipping = false;
  const reply = (answer: Answer) => output.write(ANSWER + JSON.stringify(answer) + "\n");
  const invalid = () => reply({ id: null, error: "invalid-request" });
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    const parts = chunk.split("\n");
    for (let i = 0; i < parts.length; i++) {
      const complete = i < parts.length - 1;
      if (!skipping) {
        if (held.length + parts[i].length > MAX_LINE) {
          held = "";
          skipping = true;
          invalid();
        } else {
          held += parts[i];
          if (complete && held.trim()) {
            try {
              void handle(JSON.parse(held)).then(reply);
            } catch {
              invalid();
            }
          }
        }
      }
      if (complete) {
        held = "";
        skipping = false;
      }
    }
  });
}

export function serveLocalSetupReadHelper() {
  serve(process.stdin, process.stdout, { prepare: loginPath, run: runProbe });
}
