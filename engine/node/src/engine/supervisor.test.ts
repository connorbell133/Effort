import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { address, replace, running } from "./supervisor.ts";
import { shellJoin } from "./burst.ts";

test(
  "a supervised replacement keeps the first process until the state generation commits",
  { timeout: 15_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "rex-effort-tty-"));
    const bid = "block:" + randomUUID(),
      pidfile = join(dir, "supervisor"),
      state = join(dir, "state.json");
    const url = new URL("./supervisor.ts", import.meta.url).href;
    const child = (file: string) => [
      process.execPath,
      "-e",
      'require("node:fs").writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)',
      file,
    ];
    const first = join(dir, "first"),
      next = join(dir, "next");
    const main = [
      process.execPath,
      "--input-type=module",
      "-e",
      `import {supervise} from ${JSON.stringify(url)}; import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(pidfile)},String(process.pid)); await supervise(${JSON.stringify(child(first))});`,
    ];
    const darwin = process.platform === "darwin";
    const driver = join(dir, "driver.exp");
    if (darwin) writeFileSync(driver, "set timeout -1\nspawn -noecho {*}$argv\nexpect eof\nwait\n");
    const args = darwin ? [driver, ...main] : ["-qefc", shellJoin(main), "/dev/null"];
    const tty = spawn(darwin ? "/usr/bin/expect" : "/usr/bin/script", args, {
      env: { ...process.env, REX_BLOCK: bid },
      stdio: "pipe",
    });
    const closed = once(tty, "exit");
    let output = "";
    tty.stdout.on("data", (b) => {
      output += b;
    });
    tty.stderr.on("data", (b) => {
      output += b;
    });
    async function until(check: () => boolean | Promise<boolean>) {
      for (let i = 0; i < 200; i++) {
        if (await check()) return true;
        await sleep(20);
      }
      throw Error("Timed out waiting for the terminal: " + output);
    }
    const pid = (file: string) => Number(readFileSync(file, "utf8"));
    try {
      await until(async () => existsSync(first) && (await running(bid)) === true);
      const original = pid(first);
      // A candidate that fails its startup check is rolled back and the first process keeps the terminal.
      await assert.rejects(
        replace(bid, child(next), async () => (await until(() => existsSync(next))) && false),
        /failed its startup check/,
      );
      process.kill(original, 0);
      await until(() => {
        try {
          process.kill(pid(next), 0);
          return false;
        } catch {
          return true;
        }
      });
      rmSync(next);
      await assert.rejects(
        replace(
          bid,
          child(next),
          () => until(() => existsSync(next)),
          () => {
            throw Error("disk full");
          },
          [state, "rollback"],
        ),
        /disk full/,
      );
      process.kill(original, 0);
      assert.throws(() => process.kill(pid(next), 0), { code: "ESRCH" });
      rmSync(next);
      await replace(
        bid,
        child(next),
        () => until(() => existsSync(next)),
        () => {
          process.kill(original, 0);
          writeFileSync(state, JSON.stringify({ generation: { [bid]: "accepted" } }));
        },
        [state, "accepted"],
      );
      assert.throws(() => process.kill(original, 0), { code: "ESRCH" });
      const incumbent = pid(next);
      process.kill(incumbent, 0);
      // A CLI may die immediately after preparing. The terminal consults the saved
      // generation to decide which process survives, even with no final reply.
      for (const persisted of [false, true]) {
        const candidate = join(dir, "candidate-" + persisted);
        const socket = createConnection(address(bid));
        const replies = createInterface({ input: socket })[Symbol.asyncIterator]();
        const send = (value: unknown) => socket.write(JSON.stringify(value) + "\n");
        const alive = (id: number) => {
          try {
            process.kill(id, 0);
            return true;
          } catch {
            return false;
          }
        };
        try {
          send({ argv: child(candidate), decision: [state, "prepared"] });
          assert.deepEqual(JSON.parse((await replies.next()).value!), { started: true });
          await until(() => existsSync(candidate));
          send("prepare");
          assert.deepEqual(JSON.parse((await replies.next()).value!), { prepared: true });
          if (persisted) writeFileSync(state, JSON.stringify({ generation: { [bid]: "prepared" } }));
        } finally {
          socket.destroy();
        }
        await until(() => !alive(persisted ? incumbent : pid(candidate)));
        assert.ok(alive(persisted ? pid(candidate) : incumbent));
      }
    } finally {
      if (existsSync(pidfile))
        try {
          process.kill(pid(pidfile), "SIGTERM");
        } catch {
          /* already stopped */
        }
      tty.stdin.end();
      const timer = setTimeout(() => tty.kill("SIGKILL"), 2000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
        rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);

test("supervisor commands carry the harness argv in a private file, never a long argument", async () => {
  const state = mkdtempSync(join(tmpdir(), "rex-effort-argv-test-"));
  try {
    const url = new URL("./supervisor.ts", import.meta.url).href;
    const prompt = "x".repeat(4000) + "\n'quoted' \"text\"";
    const program = `import {supervisorCommand,takeArgv,readHold} from ${JSON.stringify(url)}; import {statSync,existsSync,utimesSync,mkdirSync} from "node:fs"; import {dirname,join} from "node:path";
      const stale = join(process.env.REX_EFFORT_STATE, ".supervisor-argv", "argv-stale"); mkdirSync(stale, {recursive: true}); utimesSync(stale, 0, 0);
      const command = supervisorCommand(["claude", "--", ${JSON.stringify(prompt)}], "fixture-effort");
      const file = command[command.indexOf("--argv-file") + 1];
      const out = {command, modes: [statSync(file).mode & 0o777, statSync(dirname(file)).mode & 0o777], staleGone: !existsSync(stale), argv: takeArgv(file), left: existsSync(dirname(file))};
      const held = supervisorCommand(["codex", "resume", "T1"], undefined, {thread: "T1", config: {hooks: {}}});
      const heldFile = held[held.indexOf("--argv-file") + 1];
      out.hold = [readHold(heldFile), statSync(join(dirname(heldFile), "hold.json")).mode & 0o777, readHold(file)];
      let refused = ""; try { takeArgv(join(dirname(dirname(file)), "..", "argv-elsewhere", "argv.json")); } catch (e) { refused = e.message; }
      console.log(JSON.stringify({...out, refused}));`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env: { ...process.env, REX_EFFORT_STATE: state } });
    const r = JSON.parse(stdout);
    assert.ok(r.command.every((a: string) => a.length < 500), "no long argument reaches the Node supervisor");
    assert.deepEqual(r.command.slice(r.command.indexOf("--effort"), r.command.indexOf("--effort") + 2), ["--effort", "fixture-effort"]);
    assert.deepEqual(r.modes, [0o600, 0o700]);
    assert.ok(r.staleGone, "argv files older than a day are pruned");
    assert.deepEqual(r.argv, ["claude", "--", prompt]);
    assert.equal(r.left, false);
    assert.match(r.refused, /not a supervisor argv file/);
    assert.deepEqual(r.hold, [{ thread: "T1", config: { hooks: {} } }, 0o600, null], "a Codex thread to hold travels beside the argv");
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});
