import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));

test("pack gateway source without a desktop or engine checkout", { timeout: 30_000 }, t => {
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
