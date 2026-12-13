import { posix } from "node:path";
import { checkedEdit, fileMap } from "./moves.mjs";
const [root] = process.argv.slice(2);
const { change, write, sources } = fileMap(root);
const base = "engine/node";
for (const [path, source] of sources) {
  if (!path.startsWith(base + "/src/") || !/from "(?:\.\.\/)+mac-app\/package\.json"/.test(source)) continue;
  const release = posix.relative(posix.dirname(path), base + "/package.json");
  write(path, source.replace(/from "(?:\.\.\/)+mac-app\/package\.json"/g, 'from "' + release + '"'));
}
change("bin/rex-effort-guard/git", text => checkedEdit(text,
  'engine="$(dirname -- "$0")/../../mac-app/src/engine/guard.ts"',
  'root="$(dirname -- "$0")/../.."\n      engine="$root/engine/node/src/engine/guard.ts"\n      if [ ! -f "$engine" ]; then engine="$root/src/engine/guard.ts"; fi',
  "Git guard executable"));


write(base + "/scripts/check-boundary.mjs", String.raw`import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const top = fileURLToPath(new URL("../src/", import.meta.url));
const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
const defaults = fileURLToPath(new URL("../starter/", import.meta.url));
const violations = [];
for (const entry of readdirSync(top, { recursive: true })) {
  if (!entry.endsWith(".ts")) continue;
  const file = resolve(top, entry);
  const source = readFileSync(file, "utf8");
  const imports = source.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)(["'])([^"'\n]+)\1/g);
  for (const [, , specifier] of imports) {
    const destination = resolve(dirname(file), specifier);
    const relative = specifier.startsWith(".");
    if (specifier === "electron" || specifier.startsWith("electron/") ||
        specifier.includes("mac-app/") || specifier.includes("apps/") ||
        isAbsolute(specifier) || relative && destination !== manifest && !destination.startsWith(top) && !destination.startsWith(defaults)) {
      violations.push(entry + " imports outside the standalone engine: " + specifier);
    }
  }
}
if (violations.length) throw Error(violations.join("\n"));
console.log("Engine source boundary passed");
`);

write(base + "/scripts/build.mjs", String.raw`import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const output = join(project, "dist");
const stage = join(project, "dist-stage-" + process.pid);
mkdirSync(stage, { recursive: false });
try {
  for (const path of ["src", "bin", "starter", "rex_effort", "package.json", "pnpm-lock.yaml"]) {
    cpSync(join(project, path), join(stage, path), {
      recursive: true,
      filter: path => !basename(path).endsWith(".test.ts"),
    });
  }
  for (const path of ["LICENSE", "rex", "skills", ".claude-plugin", "hooks", "bin/rex-effort-guard"]) {
    cpSync(join(repo, path), join(stage, path), { recursive: true });
  }
  writeFileSync(join(stage, ".effort-engine-artifact"), "\n");
  execFileSync("pnpm", ["install", "--prod", "--frozen-lockfile", "--offline", "--ignore-scripts"], { cwd: stage, stdio: "inherit" });
  rmSync(output, { recursive: true, force: true });
  renameSync(stage, output);
  console.log("Built standalone Effort engine at " + output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
`);

write(base + "/scripts/smoke.mjs", String.raw`import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const temp = mkdtempSync(join(tmpdir(), "effort-engine-smoke-"));
let host;
try {
  const artifact = join(temp, "engine");
  const state = join(temp, "state");
  cpSync(fileURLToPath(new URL("../dist/", import.meta.url)), artifact, { recursive: true, verbatimSymlinks: true });
  const entry = join(artifact, "bin/rex-effort");
  const env = { HOME: temp, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: join(temp, "config"), REX_EFFORT_STATE: state };
  const profiles = execFileSync(process.execPath, [entry, "profiles", "--json"], { cwd: temp, env, encoding: "utf8" });
  assert.ok(JSON.parse(profiles).length > 0, "packaged defaults are readable");
  host = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: temp, env, stdio: ["ignore", "ignore", "inherit"] });
  const socketPath = join(state, "serve.sock");
  const deadline = Date.now() + 10_000;
  let socket;
  while (!socket && Date.now() < deadline) {
    const connecting = createConnection(socketPath);
    socket = await new Promise(resolve => {
      connecting.once("connect", () => resolve(connecting));
      connecting.once("error", () => resolve(null));
    });
    if (!socket) await sleep(40);
  }
  assert.ok(socket, "the standalone daemon opened a socket");
  const lines = createInterface({ input: socket });
  function read() {
    return once(lines, "line", { signal: AbortSignal.timeout(5_000) }).then(([line]) => JSON.parse(line));
  }
  try {
    const hello = await read();
    assert.equal(hello.version, 1);
    assert.equal(hello.engine, "typescript");
    const reply = read();
    socket.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
    const info = await reply;
    assert.equal(info.result.protocol.version, 1);
    assert.ok(info.result.protocol.operations.includes("operation.lookup"));
  } finally {
    lines.close();
    socket.destroy();
  }
  console.log("Standalone artifact resolved its defaults and answered protocol discovery");
} finally {
  if (host && host.exitCode === null && host.signalCode === null) {
    const closed = once(host, "exit", { signal: AbortSignal.timeout(10_000) }).catch(() => host.kill("SIGKILL"));
    host.kill("SIGTERM");
    await closed;
  }
  rmSync(temp, { recursive: true, force: true });
}
`);

change("mac-app/electron-builder.yml", text => {
  const keep = text.split("\n").filter(line => !/(mac-app\/src\/(?:engine|node|shared)\/|starter\/\*|rex_effort\/\*)/.test(line));
  const publish = keep.indexOf("publish:");
  if (publish === -1) throw Error("Desktop artifact configuration changed");
  keep.splice(publish, 0, "  - from: ../engine/node/dist", "    to: engine/node");
  return keep.join("\n");
});
change("mac-app/package.json", text => checkedEdit(text, '"package:mac": "pnpm build && ', '"package:mac": "pnpm --dir ../engine/node build && pnpm build && ', "desktop package script"));
change("mac-app/src/main/readEngine.ts", text => text
  .replace("import { fileURLToPath } from \"node:url\";\n", "")
  .replace("import { projectBlocks, type Bag }", "import { engineResources, projectBlocks, type Bag }")
  .replace('fileURLToPath(new URL("../../../rex_effort/", import.meta.url))', 'join(engineResources, "rex_effort")'));
change("mac-app/scripts/verify-macos-dmg.sh", text => text
  .replace("starter/prompts/backend.md rex_effort/", "engine/node/starter/prompts/backend.md engine/node/rex_effort/")
  .replaceAll("mac-app/src/node/", "engine/node/src/node/")
  .replaceAll("mac-app/src/engine/", "engine/node/src/engine/"));
