import assert from "node:assert/strict";
import { execFileSync, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stagePeer } from "./node-driver.mjs";

const temp = realpathSync(mkdtempSync(join(tmpdir(), "effort-peer-")));
const consumer = join(temp, "client");
const peer = join(temp, "peer");
const sdk = fileURLToPath(new URL("../../../packages/client-ts/", import.meta.url));

async function startPeer(address, state, audit, flags) {
  const server = spawn("python3", ["peer.py", "--contract", ".", "server", "--socket", address, "--state", state, "--audit", audit, ...flags], {
    cwd: peer, env: { HOME: peer, PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(server, "close");
  let diagnostics = "";
  server.stderr.setEncoding("utf8").on("data", chunk => { diagnostics += chunk; });
  const output = createInterface({ input: server.stdout });
  const stop = async () => {
    server.kill();
    await closed;
    assert.equal(diagnostics, "", "The Python peer logged an unexpected failure");
    unlinkSync(address);
  };
  try {
    const [ready] = await Promise.race([
      once(output, "line", { signal: AbortSignal.timeout(10_000) }),
      closed.then(() => { throw Error("The Python peer exited before starting. " + diagnostics); }),
    ]);
    assert.equal(ready, "ready");
    return { pid: server.pid, stop };
  } catch (error) {
    server.kill();
    await closed.catch(() => {});
    throw error;
  } finally {
    output.close();
  }
}

async function scenario(tamper) {
  const name = tamper ? "bad" : "v1";
  const address = join(temp, name + ".sock");
  const state = join(temp, name + "-state.json");
  const audit = join(temp, name + "-audit.jsonl");
  let owner = await startPeer(address, state, audit, tamper ? ["--tamper"] : []);
  const client = fork(join(consumer, "sdk-client.mjs"), [address, peer, ...(tamper ? ["--tamper"] : [])], {
    cwd: consumer, stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stdout = "", stderr = "";
  client.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  client.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const ended = once(client, "close");
  let restarted = false, restartError;
  client.on("message", async message => {
    try {
      assert.equal(message, "restart");
      assert.ok(!restarted && !tamper);
      restarted = true;
      const original = owner;
      owner = undefined;
      await original.stop();
      assert.ok(existsSync(state), "The peer committed the original receipt before restart");
      owner = await startPeer(address, state, audit, ["--start-down"]);
      assert.notEqual(owner.pid, original.pid);
      client.send("restored");
    } catch (error) {
      restartError = error;
      client.kill();
    }
  });
  try {
    const [code, signal] = await Promise.race([
      ended,
      once(AbortSignal.timeout(40_000), "abort").then(() => { throw Error("The SDK consumer did not finish. " + stderr); }),
    ]);
    if (restartError) throw restartError;
    const requests = readFileSync(audit, "utf8").trim().split("\n").map(JSON.parse);
    if (tamper) {
      assert.equal(code, 1);
      assert.match(stderr, /EngineContractError: The engine returned an invalid result for board/);
      assert.deepEqual(requests.map(row => row.request.op), ["ping", "board"]);
      console.log("The installed SDK rejects the malformed Board before delivering it.");
    } else {
      assert.deepEqual([code, signal], [0, null], stderr);
      assert.ok(restarted, "Recovery reopened the socket on a new process");
      const accepted = requests.filter(row => row.disposition === "committed_without_reply");
      assert.equal(accepted.length, 1, "The substitute host accepted exactly one mutation");
      const launch = accepted[0].request;
      const { effort, requestId } = launch.params;
      assert.equal(launch.op, "burst.create");
      const dispatched = requests.filter(({ request, disposition }) =>
        request.op === launch.op && ["committed_without_reply", "result"].includes(disposition));
      assert.equal(dispatched.length, 1, "The SDK sent one accepted launch frame, including after restart");
      const lookups = requests.filter(({ request }) => request.op === "operation.lookup");
      assert.deepEqual(lookups.map(({ request }) => request.params), [{ effort, requestId }, { effort: "Other", requestId }]);
      assert.equal(Object.keys(JSON.parse(readFileSync(state))).length, 1);
      assert.equal(requests.filter(row => row.request.op === "block.send").length, 1, "Only the raw test probed the unsupported mutation");
      const result = JSON.parse(stdout);
      assert.equal(result.receiptPhase, "started");
      assert.equal(result.newEpoch, true);
      console.log(JSON.stringify({ ...result, launchDispatches: dispatched.length, ownerRestart: restarted }));
    }
  } finally {
    client.kill();
    await ended.catch(() => {});
    await owner?.stop();
  }
}

try {
  stagePeer(peer);
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), '{"type":"module","private":true}\n');
  copyFileSync(new URL("test/fixtures/independent-peer.mjs", pathToFileURL(sdk)), join(consumer, "sdk-client.mjs"));
  execFileSync("pnpm", ["--dir", sdk, "pack", "--pack-destination", consumer], { stdio: "inherit" });
  const packs = readdirSync(consumer).filter(name => name.endsWith(".tgz"));
  assert.equal(packs.length, 1);
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + packs[0]], {
    cwd: consumer, env: { HOME: consumer, PATH: process.env.PATH }, stdio: "inherit",
  });
  await scenario(false);
  await scenario(true);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
