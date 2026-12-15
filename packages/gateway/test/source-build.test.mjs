import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const source = fileURLToPath(new URL("../", import.meta.url));

test("pack gateway source without a desktop or engine checkout", { timeout: 30_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), "effort-gateway-source-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const gateway = join(temp, "packages", "gateway");
  mkdirSync(gateway, { recursive: true });
  for (const path of ["bin", "src", "scripts", "index.ts", "node.ts", "package.json", "README.md"]) {
    cpSync(join(source, path), join(gateway, path), { recursive: true });
  }
  assert.equal(existsSync(join(temp, "apps")), false);
  assert.equal(existsSync(join(temp, "engine")), false);

  const env = { ...process.env };
  delete env.EFFORT_GATEWAY_HOST_RELEASE;
  const manifest = JSON.parse(readFileSync(join(gateway, "package.json"), "utf8"));
  const release = () => JSON.parse(readFileSync(join(gateway, "dist", "host-release.json"), "utf8"));
  const pack = environment => JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temp], {
    cwd: gateway, env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }))[0];

  const standalone = pack(env);
  assert.equal(standalone.version, manifest.version);
  assert.deepEqual(release(), { version: manifest.effortHostRelease });
  assert.ok(standalone.files.some(file => file.path === "dist/host-release.json"));
  assert.ok(standalone.files.some(file => file.path === "bin/rex-effort-gateway.mjs"));

  assert.deepEqual(manifest.exports["."], { types: "./index.ts", default: "./dist/index.js" });
  assert.deepEqual(manifest.exports["./node"], { types: "./node.ts", default: "./dist/node.js" });
  const consumerDir = join(temp, "consumer");
  const installed = join(consumerDir, "node_modules", "@effort", "gateway");
  mkdirSync(installed, { recursive: true });
  execFileSync("tar", ["-xzf", join(temp, standalone.filename), "--strip-components=1", "-C", installed]);
  const consumer = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { routeHosts } from "@effort/gateway";
    import { serveBridge } from "@effort/gateway/node";
    if (typeof routeHosts !== "function" || typeof serveBridge !== "function") process.exit(1);
  `], { cwd: consumerDir });
  assert.equal(consumer.length, 0);

  await t.test("installed gateway journal serializes writers without another executable", async () => {
    const module = pathToFileURL(join(installed, "dist", "provisioningJournal.js")).href;
    const { gatewayProvisioningJournal } = await import(module);
    const state = join(temp, "state");
    const socket = join(state, "owner.sock");
    const intent = { host: "local", name: "Fixture", checkout: "/fixture/selected" };
    const run = promisify(execFile);
    const script = `
      import { gatewayProvisioningJournal } from ${JSON.stringify(module)};
      const setup = gatewayProvisioningJournal(${JSON.stringify(state)}, ${JSON.stringify(socket)});
      const attempt = setup("effort.create", ${JSON.stringify(intent)});
      let won = false;
      if (!attempt.sealed) {
        try { attempt.seal({ expectedProject: "fixture-project" }); won = true; }
        catch (e) { if (!e.message.includes("already has a pending request")) throw e; }
      }
      console.log(JSON.stringify({ id: attempt.id, won }));
    `;
    const workers = await Promise.all(Array.from({ length: 6 }, () =>
      run(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, PATH: "" } })));
    const results = workers.map(({ stdout }) => JSON.parse(stdout));
    assert.equal(new Set(results.map(result => result.id)).size, 1);
    assert.equal(results.filter(result => result.won).length, 1);

    const journal = gatewayProvisioningJournal(state, socket);
    const recovered = journal("effort.create", intent);
    assert.equal(recovered.id, results[0].id);
    assert.equal(recovered.sealed, true);
    assert.equal(recovered.canResume, true);
    assert.throws(() => journal("effort.create", intent, "alternate"), /pending request/);
    assert.throws(() => journal("effort.init", { host: "local", name: "Other" }, recovered.id), /different setup action/);
    const other = gatewayProvisioningJournal(state, join(state, "other.sock"))("effort.create", intent);
    assert.notEqual(other.id, recovered.id);
    const stale = journal("effort.create", intent);
    recovered.forget();
    const next = journal("effort.create", intent);
    assert.notEqual(next.id, recovered.id);
    next.seal({ expectedProject: "other-project" });
    stale.forget();
    assert.equal(journal("effort.create", intent).id, next.id);
  });

  const coordinated = pack({ ...env, EFFORT_GATEWAY_HOST_RELEASE: "2.7.1-rc.2" });
  assert.equal(coordinated.version, manifest.version);
  assert.deepEqual(release(), { version: "2.7.1-rc.2" });

  for (const invalid of ["", "version 2", "../2.7.1", "0.1.3-.."]) {
    const rejected = spawnSync(process.execPath, ["scripts/build.mjs"], {
      cwd: gateway, env: { ...env, EFFORT_GATEWAY_HOST_RELEASE: invalid }, encoding: "utf8",
    });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Invalid Effort host release/);
    assert.deepEqual(release(), { version: "2.7.1-rc.2" });
  }
});
