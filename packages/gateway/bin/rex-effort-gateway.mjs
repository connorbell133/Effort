#!/usr/bin/env node
import release from "../dist/host-release.json" with { type: "json" };
import { main } from "../dist/standalone.js";

try {
  await main(process.argv.slice(2), release.version);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
