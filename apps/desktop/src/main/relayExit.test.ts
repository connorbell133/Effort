import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { EngineError, type Client } from "@effort/client-ts";
import type { RelayOptions } from "./sdkRelay.ts";
import type { SdkRelay } from "./rexConnection.ts";
import { stuckOwnerMessage, watchRelayExit } from "./relayExit.ts";

const held = "The Effort engine cannot start: /h/.local/state/rex-effort/serve.lock is held but nothing answers on "
  + "/h/.local/state/rex-effort/serve.sock, and Effort will not stop pid 41 (vim serve.lock) itself. Quit that process and retry.";

test("the relay's last stderr line and exit code reach the app, and stderr still reaches ours", async () => {
  const child = spawn(process.execPath, ["-e", `process.stderr.write("rex-effort: noise\\n" + ${JSON.stringify(held)} + "\\n"); process.exit(75)`],
    { stdio: ["ignore", "ignore", "pipe"] });
  const forwarded: Buffer[] = [];
  const [code, line] = await new Promise<[number | null, string]>(resolve =>
    watchRelayExit(child, (c, l) => resolve([c, l]), chunk => forwarded.push(chunk)));
  assert.equal(code, 75);
  assert.equal(line, held);
  assert.match(Buffer.concat(forwarded).toString(), /noise/);
  assert.equal(stuckOwnerMessage(line), held);
  assert.match(stuckOwnerMessage("Error: something else"), /earlier engine process still holds its lock/);
});

test("while no engine can start because of a held lock, reads fail with the reason instead of waiting", { timeout: 20_000 }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-stuck-owner-")));
  const shell = join(dir, "shell");
  const engine = join(dir, "engine");
  const fixtureEnv = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, SHELL: shell, PATH: dir, REX_EFFORT_ENGINE_EXECUTABLE: engine };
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
  writeFileSync(engine, `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(held)} + "\\n");\nprocess.exit(75);\n`, { mode: 0o700 });

  let relay: RelayOptions | undefined;
  let up = false;
  let state: "disconnected" | "rex-down" | "ready" = "disconnected";
  let subscriber: { onConnectionState?(s: typeof state): void } | undefined;
  const requests: string[] = [];
  const sdk: SdkRelay = {
    trace: (_operation, run) => run({}),
    connect(options) {
      relay = options;
      return {
        start() {}, stop() {}, up: () => up, ready: () => up, connectionState: () => state,
        subscribe(listener: typeof subscriber) { subscriber = listener; return () => {}; },
        async requestEngine(op: string) {
          requests.push(op);
          if (state === "disconnected") throw new EngineError("unavailable_before_dispatch", "Fixture owner is down");
          return [];
        },
      } as unknown as Client;
    },
  };
  const rex = await import("./rexConnection.ts");
  const setups: unknown[] = [];
  const unsubscribe = rex.subscribe(event => setups.push(event));
  rex.start(sdk);
  stopConnection = () => { unsubscribe(); rex.stop(); };

  const child = relay!.start();
  await new Promise(resolve => child.once("close", resolve));
  await delay(10);
  await assert.rejects(rex.portfolio(), (error: EngineError) => error.message === held && error.code === "unavailable_before_dispatch");
  await assert.rejects(rex.requestOwner("board", { effort: "e" } as never), { message: held });
  assert.deepEqual(requests, [], "nothing waits on an engine that cannot start");
  assert.deepEqual(setups, [{ host: "local", setup: true }], "open screens refetch once and show the reason");

  // A new owner is identified while Rex is still down: host-only reads work again and screens refetch.
  state = "rex-down";
  subscriber?.onConnectionState?.(state);
  assert.deepEqual(setups, [{ host: "local", setup: true }, { host: "local", setup: true }]);
  assert.deepEqual(await rex.portfolio(), []);
});
