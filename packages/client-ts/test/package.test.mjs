import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("install only the tarball and use the public API over a real Unix socket", t => {
  const cwd = mkdtempSync(join(tmpdir(), "effort-sdk-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const archiveDirectory = process.env.EFFORT_SDK_ARTIFACT_DIR ? resolve(process.env.EFFORT_SDK_ARTIFACT_DIR) : cwd;
  const [archive] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", archiveDirectory], { encoding: "utf8" }));
  assert.ok(archive.files.every(({ path }) => /^(dist\/(index|node|launcher|protocol|board|blockDiff|provisioning|projections|recovery|callerBurst|contract\.generated)(\.js|\.d\.ts)|package\.json|README\.md|LICENSE)$/.test(path)));
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", join(archiveDirectory, archive.filename)], { cwd });
  const packageRoot = join(cwd, "node_modules/@effort/client-ts");
  for (const file of ["index", "protocol", "board", "blockDiff", "provisioning", "projections", "recovery", "callerBurst", "contract.generated"]) {
    assert.doesNotMatch(readFileSync(join(packageRoot, "dist", file + ".js"), "utf8"), /node:|require\(|process\./);
  }

  writeFileSync(join(cwd, "browser.ts"), `
    import { createBoardCache, createClient, type Board, type OperationReceipt, type ProvisioningReceipt, type InspectedProject, type CallerBurstSelection } from "@effort/client-ts";
    const client = createClient({ connect: () => ({ write() {}, close() {} }) });
    const cache = createBoardCache();
    const release = client.subscribe({ onPatch: patch => { cache.patch({ host: "local", effort: "Fixture" }, patch); } });
    release();
    const board: Promise<Board> = client.requestEngine("board", { effort: "Fixture" });
    const receipt: Promise<OperationReceipt | null> = client.requestEngine("operation.lookup", { effort: "Fixture", requestId: "launch-1" });
    const project: Promise<InspectedProject> = client.inspectProject({ host: "local", checkout: "/tmp/fixture" });
    const provisioning: Promise<ProvisioningReceipt | null> = client.lookupProvisioning({ requestId: "provision-1" });
    const profiles: Promise<Array<{ name: string }>> = client.requestEngine("profiles", { effort: "Fixture" });
    const scope: Promise<CallerBurstSelection> = client.requestEngine("burst.caller.resolve", { caller: { cwd: "/project" }, intent: "create" });
    void scope.then(selection => client.requestEngine("burst.caller.create", {
      ...selection, options: { profile: "backend" }, requestId: "caller-launch", task: "Inspect"
    }));
    // @ts-expect-error Checkout approval belongs to the trusted host.
    void scope.then(selection => client.requestEngine("burst.caller.check", { ...selection, options: { approved: true } }));
    // @ts-expect-error A remote host cannot provision a local directory.
    client.inspectProject({ host: "remote", checkout: "/tmp/fixture" });
    // @ts-expect-error Missing durable identity.
    client.requestEngine("operation.lookup", { effort: "Fixture" });
    // @ts-expect-error Only named operations are supported.
    client.requestEngine("future", {});
  `);
  writeFileSync(join(cwd, "socket-consumer.ts"), `
    import { createClient } from "@effort/client-ts";
    import { socketTransport } from "@effort/client-ts/node";
    const client = createClient({ connect: socketTransport("peer.sock") });
  `);
  writeFileSync(join(cwd, "launcher-consumer.ts"), `
    import { ensureEngineReady, startEngineRelay } from "@effort/client-ts/node/launcher";
    const readyOwner: Promise<void> = ensureEngineReady({ executable: "/opt/effort/independent", mode: "connect-only" });
    startEngineRelay({ bundledNode: { entry: "/opt/effort/bundled" } }).stdin.end();
  `);
  const compiler = resolve("node_modules/.bin/tsc");
  const options = ["--noEmit", "--strict", "--target", "ES2022", "--module", "NodeNext"];
  execFileSync(compiler, [...options, "browser.ts", "socket-consumer.ts"], { cwd, stdio: "inherit" });
  execFileSync(compiler, [...options, "--types", "node", "--typeRoots", resolve("node_modules/@types"), "launcher-consumer.ts"], { cwd, stdio: "inherit" });

  writeFileSync(join(cwd, "independent engine"), '#!/bin/sh\n[ "$1" = serve ] && [ "$2" = --connect ] || exit 9\nprintf \'%s\\n\' \'{"version":1,"engine":"typescript","link":"down"}\'\nread -r unused || :\n', { mode: 0o700 });
  writeFileSync(join(cwd, "probe.mjs"), `
    import assert from "node:assert/strict";
    import { createServer } from "node:net";
    import { createInterface } from "node:readline";
    import { once } from "node:events";
    import { resolve } from "node:path";
    import { createClient } from "@effort/client-ts";
    import { socketTransport } from "@effort/client-ts/node";
    import { ensureEngineReady } from "@effort/client-ts/node/launcher";
    await ensureEngineReady({ executable: resolve("independent engine"), timeoutMs: 3000 });
    const server = createServer(socket => {
      socket.write('{"version":1,"engine":"type');
      socket.write('script","link":"up"}\\n');
      createInterface({ input: socket }).on("line", line => {
        const { id, op } = JSON.parse(line);
        if (op === "ping") socket.write(JSON.stringify({ id, result: { runtime: "typescript" } }) + "\\n");
        else {
          assert.equal(op, "poll");
          socket.write(JSON.stringify({ id, result: { ok: true } }) + "\\n");
        }
      });
    });
    server.listen("peer.sock");
    await once(server, "listening");
    const ready = Promise.withResolvers();
    const client = createClient({ connect: socketTransport("peer.sock"), onState: up => { if (up) ready.resolve(); } });
    try {
      client.start();
      await ready.promise;
      assert.deepEqual(await client.requestEngine("poll", {}), { ok: true });
    } finally {
      client.stop();
      server.close();
    }
  `);
  execFileSync(process.execPath, ["probe.mjs"], { cwd, timeout: 10_000, stdio: "inherit" });
});
