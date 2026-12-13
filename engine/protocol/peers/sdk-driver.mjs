import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { stagePeer } from "./node-driver.mjs";

const run = promisify(execFile);
const temp = realpathSync(mkdtempSync(join(tmpdir(), "effort-peer-")));
const consumer = join(temp, "client");
const peer = join(temp, "peer");
const sdk = fileURLToPath(new URL("../../../packages/client-ts/", import.meta.url));

async function scenario(tamper) {
  const address = join(temp, tamper ? "bad.sock" : "v1.sock");
  const server = spawn("python3", ["peer.py", "--contract", ".", "server", "--socket", address, ...(tamper ? ["--tamper"] : [])], {
    cwd: peer, env: { HOME: peer, PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(server, "close");
  let diagnostics = "";
  server.stderr.setEncoding("utf8").on("data", chunk => { diagnostics += chunk; });
  const output = createInterface({ input: server.stdout });
  try {
    const [ready] = await Promise.race([
      once(output, "line", { signal: AbortSignal.timeout(10_000) }),
      closed.then(() => { throw Error("The Python peer exited before starting. " + diagnostics); }),
    ]);
    assert.equal(ready, "ready");
    const call = run(process.execPath, ["sdk-client.mjs", address, peer], { cwd: consumer, timeout: 25_000 });
    if (tamper) {
      await assert.rejects(call, error => /Board result mismatch/.test(error.stderr));
      console.log("Changing the public Board result causes the independent check to fail.");
    } else {
      const { stdout } = await call;
      assert.deepEqual(JSON.parse(stdout), { boardPatch: true, preflight: true, lostReply: true, receiptPhase: "uncertain", rexDown: true });
      console.log(stdout.trim());
    }
    assert.deepEqual(await closed, [0, null], diagnostics);
  } finally {
    output.close();
    server.kill();
    await closed.catch(() => {});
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
