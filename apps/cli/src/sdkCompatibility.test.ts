import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("only source commands can use compatibility when the client SDK is unavailable", { timeout: 15_000 }, t => {
  const dir = mkdtempSync("/tmp/effort-cli-missing-sdk-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const source = join(dir, "apps", "cli");
  mkdirSync(source, { recursive: true });
  for (const part of ["bin", "src", "package.json"]) cpSync(from("../" + part), join(source, part), { recursive: true });
  symlinkSync(from("../../../engine"), join(dir, "engine"), "dir");
  // Source-only compatibility includes the independently invoked private engine.
  mkdirSync(join(dir, "bin"));
  cpSync(from("../../../bin/rex-effort-engine"), join(dir, "bin", "rex-effort-engine"));

  const state = join(dir, "state");
  mkdirSync(join(state, "efforts"), { recursive: true });
  writeFileSync(join(state, "efforts", "Fixture.json"), JSON.stringify({ session: "Fixture" }));
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    console.log(JSON.stringify(process.argv[2] === "session"
      ? { sessions: [{ session_id: "session:fixture", label: "Fixture" }] }
      : { sid: "session:fixture", here: "session:fixture", blocks: [] }));
  `, { mode: 0o700 });
  const env = { HOME: dir, REX_EFFORT_HOME: state, REX_EFFORT_STATE: state, PATH: [dir, "/usr/bin", "/bin"].join(delimiter) };
  const run = (cli: string, ...args: string[]) => {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, [join(cli, "bin", "rex-effort"), "-e", "Fixture", ...args], {
      cwd: dir, env, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(error);
    return { status, stdout, stderr };
  };
  const checkCompatibility = () => {
    assert.deepEqual(run(source, "archived", "--json"), { status: 0, stdout: "[]\n", stderr: "" });
    assert.deepEqual(run(source, "holds"), { status: 0, stdout: "nothing held\n", stderr: "" });
    const delivery = run(source, "checks", "--json");
    assert.equal(delivery.status, 1);
    assert.equal(delivery.stdout, "");
    assert.match(delivery.stderr, /REX_BLOCK is not set/);
  };
  checkCompatibility();

  const sdk = join(source, "node_modules", "@effort", "client-ts");
  mkdirSync(join(sdk, "dist"), { recursive: true });
  cpSync(from("../../../packages/client-ts/package.json"), join(sdk, "package.json"));
  checkCompatibility();
  writeFileSync(join(sdk, "dist", "index.js"), 'import "missing-transitive-fixture"; export class EngineError extends Error {} export function createClient() {}\n');
  writeFileSync(join(sdk, "dist", "node.js"), "export function socketTransport() {}\n");
  const brokenDependency = run(source, "archived", "--json");
  assert.equal(brokenDependency.status, 1);
  assert.equal(brokenDependency.stdout, "");
  assert.match(brokenDependency.stderr, /Cannot find package 'missing-transitive-fixture'/);

  const installed = join(dir, "installed");
  execFileSync(process.execPath, [from("../scripts/build.mjs"),
    "--commands", from("../../../engine/node/src/engine/commands.json"),
    "--sdk", from("../../../packages/client-ts"), "--output", installed], { cwd: dir, stdio: "pipe" });
  rmSync(join(installed, "node_modules", "@effort", "client-ts"), { recursive: true });
  for (const args of [["archived", "--json"], ["checks", "--json"], ["holds"]]) {
    const rejected = run(installed, ...args);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /Cannot find package '@effort\/client-ts'/);
  }
  assert.deepEqual(readdirSync(state).sort(), ["burst.json", "command-outcomes", "efforts"],
    "compatibility commands leave only local configuration and command outcomes");
});
