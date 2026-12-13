import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const desktop = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const engine = fileURLToPath(new URL("../../../engine/node/", import.meta.url));
execFileSync("pnpm", ["--dir", engine, "build", desktop.version], { stdio: "inherit" });
