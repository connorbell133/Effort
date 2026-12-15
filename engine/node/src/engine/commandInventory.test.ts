import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("every CLI command has a classified owner and a verified fixture reference", () => {
  const catalog = readFileSync(new URL("./commands.json", import.meta.url));
  const schema = JSON.parse(catalog.toString("utf8"));
  const document = new URL("../../../../docs/engine-command-inventory.md", import.meta.url);
  assert.deepEqual(readFileSync(new URL("../apps/cli/src/commands.json", document)), catalog,
    "the checkout CLI catalog must match the engine's command catalog byte for byte");
  const inventory = readFileSync(document, "utf8");
  const rows = [...inventory.matchAll(/^\| \x60([\w-]+)\x60 \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm)];
  assert.deepEqual(rows.map(row => row[1]).sort(), Object.keys(schema).sort());
  const classifications = new Set(["Client presentation", "Public engine", "Private engine", "Offline administration"]);
  for (const [, command, classText, mode, verification] of rows) {
    const owners = classText!.trim().split(" / ");
    assert.ok(owners.every(owner => classifications.has(owner)), command + " has an unclassified owner");
    assert.ok(mode!.trim(), command + " needs mode and caller context");
    const links = [...verification!.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)];
    assert.ok(links.length, command + " needs a test or manual fixture link");
    for (const [, target] of links) {
      if (target === "#manual-fixtures") {
        assert.match(inventory, /^## Manual fixtures$/m);
      } else {
        assert.ok(target!.endsWith(".test.ts") || target!.endsWith(".test.mjs"), command + " links to a non-test: " + target);
        assert.ok(existsSync(new URL(target!, document)), command + " links to a missing fixture: " + target);
      }
    }
  }
});

test("doctor is usable before startup and CLI relays reuse the one local daemon", { timeout: 15_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-offline-commands-");
  const socket = join(dir, "serve.sock");
  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: `${dir}:/usr/bin:/bin` };
  const peers: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    await Promise.all(peers.map(async peer => {
      if (peer.exitCode !== null || peer.signalCode !== null) return;
      const exited = once(peer, "exit");
      peer.kill();
      const force = setTimeout(() => peer.kill("SIGKILL"), 1500).unref();
      await exited.finally(() => clearTimeout(force));
    }));
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts/Demo.json"), JSON.stringify({ session: "Demo" }));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const args = process.argv.slice(2);
    if (args[0] === "session" && args[1] === "list") console.log('{"sessions":[]}');
    else if (args[0] === "do") console.log('{}');
    else process.exitCode = 1;
  `, { mode: 0o700 });

  const initial = await promisify(execFile)(process.execPath, [entry, "-e", "Demo", "doctor", "--json"], { env, timeout: 5000 });
  assert.ok(JSON.parse(initial.stdout).problems.some((problem: string) => problem.includes("no Rex session named 'Demo'")));
  assert.equal(existsSync(socket), false, "diagnosis did not start the daemon");

  const daemon = spawn(process.execPath, [entry, "serve", "--daemon"], { env, stdio: "ignore" });
  peers.push(daemon);
  for (let i = 0; !existsSync(socket) && i < 100; i++) await delay(25);
  assert.equal(existsSync(socket), true);

  for (const id of [10, 20]) {
    const peer = spawn(process.execPath, [entry, "serve", "--connect"], { env, stdio: ["pipe", "pipe", "pipe"] });
    peers.push(peer);
    const lines = createInterface({ input: peer.stdout! });
    let answered = false;
    peer.stdin!.write(JSON.stringify({ id, op: "ping" }) + "\n");
    for await (const line of lines) {
      const response = JSON.parse(line);
      if (response.id !== id) continue;
      assert.equal(response.result.runtime, "typescript");
      assert.equal(response.result.pid, daemon.pid, "the relay reused the existing local owner");
      answered = true;
      peer.stdin!.end();
      break;
    }
    assert.equal(answered, true, "the relay answered before exiting");
  }
});
