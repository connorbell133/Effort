import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

function regularFile(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw Error("Expected a regular CLI build input file: " + path);
  return path;
}

function portableResource(path) {
  const entry = lstatSync(path);
  if (!entry.isDirectory() && !entry.isFile()) throw Error("Non-portable CLI build resource: " + path);
  return true;
}

const cli = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: { commands: { type: "string" }, sdk: { type: "string" }, output: { type: "string" } } });
if (!values.commands || !values.sdk) throw Error("Supply --commands with a CLI command schema and --sdk with a built @effort/client-ts package.");

const commands = regularFile(resolve(values.commands));
const sdk = realpathSync(values.sdk);
const target = resolve(values.output ?? join(cli, "dist"));
for (const input of [join(cli, "bin"), join(cli, "src"), sdk]) {
  const difference = relative(input, target);
  if (difference !== ".." && !difference.startsWith(".." + sep) && !isAbsolute(difference))
    throw Error("Choose an output path outside the CLI source and SDK inputs.");
}
const sdkManifest = regularFile(join(sdk, "package.json"));
const sdkPackage = JSON.parse(readFileSync(sdkManifest, "utf8"));
const cliPackage = JSON.parse(readFileSync(regularFile(join(cli, "package.json")), "utf8"));
const schema = JSON.parse(readFileSync(commands, "utf8"));
if (!schema || Array.isArray(schema) || typeof schema !== "object" || !Object.hasOwn(schema, "serve") ||
    !Object.values(schema).every(command => typeof command?.description === "string" && Array.isArray(command.args)))
  throw Error("The CLI command schema must contain the published command inventory.");
if (sdkPackage.name !== "@effort/client-ts" || !lstatSync(join(sdk, "dist", "index.js"), { throwIfNoEntry: false })?.isFile()
    || !lstatSync(join(sdk, "dist", "node.js"), { throwIfNoEntry: false })?.isFile())
  throw Error("Supply a built @effort/client-ts package with its standard and Node entries.");

const manifestPath = join(target, "cli-artifact.json");
const existing = lstatSync(target, { throwIfNoEntry: false });
if (existing && (!existing.isDirectory() || (readdirSync(target).length && !lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile())))
  throw Error("Choose an empty output path or an existing Effort CLI artifact directory.");
mkdirSync(dirname(target), { recursive: true });
const workspace = mkdtempSync(join(dirname(target), ".cli-artifact-"));
const output = join(workspace, "next");
const backup = join(workspace, "previous");
let preserveBackup = false;
try {
  mkdirSync(output);
  cpSync(join(cli, "bin"), join(output, "bin"), { recursive: true, filter: portableResource });
  // Ship only the public dispatcher. The checkout entry binds private engine and web source.
  const checkoutFiles = new Set(["main.ts", "commandMetadata.ts"].map(name => join(cli, "src", name)));
  cpSync(join(cli, "src"), join(output, "src"), {
    recursive: true,
    filter: path => !checkoutFiles.has(path) && basename(path) !== "fixtures" && !basename(path).endsWith(".test.ts") && portableResource(path),
  });
  writeFileSync(join(output, "src", "main.ts"), 'export { runCli as main } from "./dispatch.ts";\n');
  cpSync(commands, join(output, "src", "commands.json"));
  writeFileSync(join(output, "src", "commandMetadata.ts"), 'export { default as commandMetadata } from "./commands.json" with { type: "json" };\n');
  const bundledSdk = join(output, "node_modules", "@effort", "client-ts");
  mkdirSync(bundledSdk, { recursive: true });
  cpSync(join(sdk, "dist"), join(bundledSdk, "dist"), { recursive: true, filter: portableResource });
  cpSync(sdkManifest, join(bundledSdk, "package.json"));
  // A development link is local to the checkout. The installed artifact already has the public SDK.
  writeFileSync(join(output, "package.json"), JSON.stringify({ ...cliPackage, scripts: undefined, dependencies: undefined }, null, 2) + "\n");
  writeFileSync(join(output, "cli-artifact.json"), JSON.stringify({
    format: 1, node: ">=24", version: cliPackage.version, clientVersion: sdkPackage.version,
    executable: "bin/rex-effort", readExecutable: "bin/rex-effort-read",
    resources: ["bin", "src", "package.json", "node_modules/@effort/client-ts"],
  }, null, 2) + "\n");

  if (lstatSync(target, { throwIfNoEntry: false })) renameSync(target, backup);
  try {
    renameSync(output, target);
  } catch (error) {
    if (lstatSync(backup, { throwIfNoEntry: false })) {
      preserveBackup = true;
      renameSync(backup, target);
      preserveBackup = false;
    }
    throw error;
  }
} finally {
  if (!preserveBackup) rmSync(workspace, { recursive: true, force: true });
}
