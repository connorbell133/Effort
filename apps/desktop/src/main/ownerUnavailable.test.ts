import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { EngineError, type Client } from "@effort/client-ts";
import type { RelayOptions } from "./sdkRelay.ts";
import type { SdkRelay } from "./rexConnection.ts";

test("while the owner is unavailable, desktop reports the engine is required and never reads Rex itself", { timeout: 30_000 }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-owner-unavailable-")));
  const shell = join(dir, "shell");
  const stub = join(dir, "stub.cjs");
  const log = join(dir, "calls.jsonl");
  const fixtureEnv = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: shell, PATH: dir };
  const previous = Object.keys(fixtureEnv).map(key => [key, process.env[key]] as const);
  let stopConnection = () => {};
  t.after(() => {
    stopConnection();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, fixtureEnv);
  writeFileSync(shell, `#!${process.execPath}\nprocess.stdout.write("\\0__PATH__" + process.env.PATH + "\\0");\n`, { mode: 0o700 });
  writeFileSync(log, "");
  writeFileSync(stub, `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(1)) + "\\n");
process.exit(1);`, { mode: 0o755 });
  symlinkSync(stub, join(dir, "rex"));

  let relay: RelayOptions | undefined;
  const requests: string[] = [];
  const sdk: SdkRelay = {
    trace: (_operation, run) => run({}),
    connect(options) {
      relay = options;
      return {
        start() {}, stop() {}, up: () => false, ready: () => false,
        ownerLink: async () => { throw new EngineError("unavailable_before_dispatch", "Fixture owner is down"); },
        async requestEngine(op: string) {
          requests.push(op);
          if (op === "archived.screen") return null; // a live block: the view asks for its screen next
          throw new EngineError("unavailable_before_dispatch", "Fixture owner is down");
        },
      } as unknown as Client;
    },
  };

  const rex = await import("./rexConnection.ts");
  const { handlers } = await import("./handlers.ts");
  rex.start(sdk);
  stopConnection = rex.stop;

  await assert.rejects(handlers.capture("block:live"), /needs a connected Effort engine/);
  relay?.onEvent?.({ event: "block_output", session: "session:unknown", block: "block:live" } as never);
  relay?.onState?.(false);
  await delay(3500); // past the start grace period and the old 2 s restart wait, when Rex events used to start
  assert.deepEqual(requests, ["archived.screen", "screen", "call"]);
  const rexCalls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  assert.deepEqual(rexCalls, [], "no rex capture, session list or event stream from desktop");
});
