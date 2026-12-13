import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Stage the peer and public JSON only. It never receives the engine's source or test state. */
export function stagePeer(directory) {
  mkdirSync(directory);
  const corpus = fileURLToPath(new URL("../", import.meta.url));
  for (const name of readdirSync(corpus).filter(name => name.endsWith(".json"))) {
    copyFileSync(join(corpus, name), join(directory, name));
  }
  copyFileSync(new URL("./peer.py", import.meta.url), join(directory, "peer.py"));
}

export async function exerciseNodePeer(temp, engineSocket, repo, ids) {
  const directory = join(temp, "peer");
  stagePeer(directory);
  const address = join(temp, "p.sock");
  const sockets = new Set();
  let writes = 0, dropped = 0, observedBlock = false;
  const proxy = createServer(front => {
    const back = createConnection(engineSocket);
    sockets.add(front).add(back);
    let launchId;
    let withheld = false;
    function closeAfterReplyAndPatch() {
      if (!withheld || !observedBlock) return;
      front.end();
      back.destroy();
    }
    front.on("error", () => back.destroy()).once("close", () => { sockets.delete(front); back.destroy(); });
    back.on("error", () => front.destroy()).once("close", () => { sockets.delete(back); front.end(); });
    createInterface({ input: front }).on("error", () => {}).on("line", line => {
      const request = JSON.parse(line);
      if (request.op === "burst.create") {
        writes++;
        launchId = request.id;
      }
      back.write(line + "\n");
    });
    createInterface({ input: back }).on("error", () => {}).on("line", line => {
      const reply = JSON.parse(line);
      if (launchId !== undefined && reply.id === launchId) {
        dropped++;
        withheld = true;
      } else if (!front.writableEnded) {
        front.write(line + "\n");
      }
      const patch = reply.patch;
      if (launchId !== undefined && patch?.effort === "Baseline" &&
          (patch.block === ids.Launch || patch.home?.blocks.some(row => row.id === ids.Launch))) {
        observedBlock = true;
      }
      closeAfterReplyAndPatch();
    });
  });
  proxy.listen(address);
  await once(proxy, "listening");
  try {
    const { stdout } = await run("python3", ["peer.py", "--contract", ".", "node-client", "--socket", address,
      "--effort", "Baseline", "--lead", ids.Lead, "--block", ids.Launch, "--repo", repo], {
      cwd: directory, env: { HOME: directory, PATH: process.env.PATH }, timeout: 45_000,
    });
    const { requestId, ...result } = JSON.parse(stdout);
    assert.ok(typeof requestId === "string" && requestId.length > 0);
    assert.deepEqual(result, { boardPatch: true, lostReply: true, receiptPhase: "started", unsupported: "unsupported_operation" });
    assert.equal(writes, 1, "The peer wrote exactly one launch frame before its recovery");
    assert.equal(dropped, 1, "The relay withheld exactly one real engine reply");
    return { ...result, requestId, launchDispatches: writes, withheldReplies: dropped };
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => proxy.close(resolve));
  }
}

if (import.meta.main) {
  const [temp, engineSocket, repo, lead, launched] = process.argv.slice(2);
  console.log(JSON.stringify(await exerciseNodePeer(temp, engineSocket, repo, { Lead: lead, Launch: launched })));
}
