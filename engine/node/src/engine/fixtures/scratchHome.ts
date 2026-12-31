// The effort home and state folder of a test process: temporary ones, never this machine's own. `pnpm test` loads this
// before every test file. A file that takes checkout locks or reads burst settings in process imports it first, so it
// is safe run by itself too: the engine reads both paths once, as its modules load.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "effort-test-home-"));
process.env.REX_EFFORT_HOME = join(root, "home");
process.env.REX_EFFORT_STATE = join(root, "state");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
