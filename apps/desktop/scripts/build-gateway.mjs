import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const gateway = new URL("../../../packages/gateway/", import.meta.url);
const sdk = fileURLToPath(new URL("../../../packages/client-ts/", import.meta.url));
const dependency = fileURLToPath(new URL("node_modules/@effort/client-ts", gateway));
if (!lstatSync(dependency, { throwIfNoEntry: false })) {
  mkdirSync(dirname(dependency), { recursive: true });
  symlinkSync(relative(dirname(dependency), sdk), dependency, "dir");
}
execFileSync(process.execPath, [fileURLToPath(new URL("scripts/build.mjs", gateway))], { stdio: "inherit" });
