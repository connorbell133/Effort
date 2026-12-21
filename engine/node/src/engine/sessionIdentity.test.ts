// EFT-299: an effort follows its Rex session by id. Renaming the session in Rex must not make a running effort look
// gone (and so offer Archive), and another session given the old label must not become the effort.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bag } from "./core.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-session-identity-"));
const bin = join(scratch, "bin"), listing = join(scratch, "sessions.json");
mkdirSync(bin);
// A Rex whose sessions come from a file the test rewrites, as a rename in Rex would. `do` answers snap.lua's name query.
writeFileSync(join(bin, "rex"), `#!${process.execPath}
const args = process.argv.slice(2);
const listed = require("node:fs").readFileSync(${JSON.stringify(listing)}, "utf8");
if (args[0] === "session" && args[1] === "list") process.stdout.write(listed);
else if (args[0] === "do") {
  const { name } = JSON.parse(args.at(-1));
  const s = JSON.parse(listed).sessions.find(s => (name.startsWith("session:") ? s.session_id : s.label) === name);
  console.log(JSON.stringify(s ? { sid: s.session_id, label: s.label } : {}));
} else { console.error("unexpected Rex call", args); process.exit(1); }
`, { mode: 0o700 });
process.env.PATH = bin + ":" + process.env.PATH;
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
const { effortSession, effortSessionId, followSession, loadConfig } = await import("./core.ts");
const { doctor, portfolio } = await import("./model.ts");
const { sessionOwners } = await import("./serve.ts");
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const efforts = join(scratch, "config", "efforts");
const rex = (...sessions: [string, string][]) =>
  writeFileSync(listing, JSON.stringify({ sessions: sessions.map(([session_id, label]) => ({ session_id, label })) }));
const effort = (name: string, fields: Bag) => {
  mkdirSync(efforts, { recursive: true });
  writeFileSync(join(efforts, name + ".json"), JSON.stringify({ orchestrator: "Orchestrator", ...fields }));
  return loadConfig(name);
};
const saved = (name: string) => JSON.parse(readFileSync(join(efforts, name + ".json"), "utf8"));
const gone = (problems: string[]) => problems.some((line) => line.startsWith("no Rex session named"));

test("a config from before session ids records its session's id, then follows a rename", () => {
  rex(["session:a", "qa-b"]);
  const cfg = effort("qa-b", { session: "qa-b" });
  assert.equal(effortSessionId(cfg), "session:a");
  assert.equal(saved("qa-b").session_id, "session:a", "the first lookup by label records the id");

  rex(["session:a", "qa-b-renamed"]);
  const renamed = loadConfig("qa-b");
  assert.equal(effortSessionId(renamed), "session:a", "the effort still finds its renamed session");
  assert.equal(renamed.session, "qa-b-renamed");
  assert.equal(saved("qa-b").session, "qa-b-renamed", "the config follows the new label");
  const problems = doctor(renamed, [{ session_id: "session:a", label: "qa-b-renamed" }], [], false);
  assert.ok(!gone(problems));
  // EFT-345: the id the engine records is its own key, not a stray setting that gives every effort a problem.
  assert.deepEqual(problems.filter((line) => line.startsWith("setting ")), []);
});

test("a session that takes over the old label is not the effort's", () => {
  const cfg = effort("qa-c", { session: "qa-c", session_id: "session:c" });
  rex(["session:other", "qa-c"]);
  assert.throws(() => effortSessionId(cfg), /no Rex session named qa-c/);
  assert.ok(gone(doctor(cfg, [{ session_id: "session:other", label: "qa-c" }], [], false)), "a session that is gone still says so");
  rex(["session:other", "qa-c"], ["session:c", "qa-c-renamed"]);
  assert.equal(effortSessionId(loadConfig("qa-c")), "session:c");
  assert.equal(saved("qa-c").session, "qa-c-renamed");
});

test("a block in a renamed session still finds its effort", () => {
  effort("qa-d", { session: "qa-d", session_id: "session:d" });
  rex(["session:d", "renamed-d"]);
  const cfg = loadConfig("session:d");
  assert.equal(cfg.name, "qa-d");
  assert.ok(cfg._path, "the block's session resolves to the configured effort, not a plain session");
  assert.equal(cfg.session, "renamed-d");
});

test("a rename does not take a label another effort already uses", () => {
  effort("qa-e", { session: "shared" });
  const cfg = effort("qa-f", { session: "qa-f", session_id: "session:f" });
  assert.equal(followSession(cfg, { session_id: "session:f", label: "shared" }), false);
  assert.equal(saved("qa-f").session, "qa-f");
  assert.equal(effortSession(cfg, [{ session_id: "session:f", label: "shared" }])?.session_id, "session:f",
    "the id still links the effort");
});

test("the service keeps a renamed effort live and leaves a new session with its old label plain", () => {
  const recorded = effort("qa-g", { session: "qa-g", session_id: "session:g" });
  const unrecorded = effort("qa-h", { session: "qa-h" });
  const live = [{ session_id: "session:g", label: "qa-g-renamed" }, { session_id: "session:new", label: "qa-g" },
    { session_id: "session:h", label: "qa-h" }];
  const owners = sessionOwners([recorded, unrecorded], live, true);
  assert.equal(owners.get("session:g")?.name, "qa-g");
  assert.equal(owners.get("session:h")?.name, "qa-h");
  assert.equal(owners.has("session:new"), false);
  assert.equal(saved("qa-g").session, "qa-g-renamed");
  assert.equal(saved("qa-h").session_id, "session:h");
});

test("rex-effort doctor on a renamed session reports a running effort, not a gone one", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const dir = mkdtempSync("/tmp/effort-renamed-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts/qa-b.json"), JSON.stringify({ session: "qa-b", session_id: "session:qa", orchestrator: "Orchestrator" }));
  // Rex after `rex session rename session:qa qa-b-renamed`. `do` answers snap.lua's name and block queries.
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const args = process.argv.slice(2);
    const sessions = [{ session_id: "session:qa", label: "qa-b-renamed" }];
    if (args[0] === "session" && args[1] === "list") console.log(JSON.stringify({ sessions }));
    else if (args[0] === "do") {
      const q = JSON.parse(args.at(-1));
      if (q.name !== undefined) {
        const s = sessions.find(s => s.session_id === q.name || s.label === q.name);
        console.log(JSON.stringify(s ? { sid: s.session_id, label: s.label } : {}));
      }
      else console.log(JSON.stringify({ view: { windows: [] }, blocks: [] }));
    } else process.exitCode = 1;
  `, { mode: 0o700 });
  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: `${dir}:/usr/bin:/bin` };
  const { stdout } = await promisify(execFile)(process.execPath, [entry, "-e", "qa-b", "doctor", "--json"], { env, timeout: 10000 });
  const report = JSON.parse(stdout);
  assert.ok(!gone(report.problems), report.problems.join("\n"));
  assert.equal(JSON.parse(readFileSync(join(dir, "efforts/qa-b.json"), "utf8")).session, "qa-b-renamed");
});

test("the portfolio lists a new session that took a gone effort's label as a plain session, not as that effort", async () => {
  effort("qa-p", { session: "qa-p", session_id: "session:p-old" });
  rex(["session:p-new", "qa-p"]);
  const rows = (await portfolio()).filter((row: Bag) => row.session === "qa-p");
  assert.deepEqual(rows.map((row: Bag) => [row.effort, row.live]).sort(), [[false, true], [true, false]]);
});

test("registration reuses only the exact owned session and refuses a separate name collision", async () => {
  const { runWorkflowOperation } = await import("./provisioningOperations.ts");
  const register = async (session: string, requestId: string) => await runWorkflowOperation("effort.init", { host: "local", requestId, session }) as import("../shared/provisioning.ts").ProvisioningReceipt;
  rex(["session:adoption", "Effort App"], ["session:collision", "Effort-App"]);
  const first = await register("session:adoption", "adopt-exact-first");
  assert.equal(first.phase, "complete");
  const before = saved("Effort-App");
  assert.equal(before.session_id, "session:adoption");
  const again = await register("session:adoption", "adopt-exact-retry");
  assert.equal(again.phase, "complete");
  if (again.phase === "complete") assert.equal(again.effort.disposition, "reused");
  const retryReceipt = join(scratch, "state", "provisioning-receipts", "adopt-exact-retry.json");
  const interrupted = JSON.parse(readFileSync(retryReceipt, "utf8"));
  delete interrupted.outcome.result;
  writeFileSync(retryReceipt, JSON.stringify(interrupted));
  const recovered = await runWorkflowOperation("provisioning.lookup", { requestId: "adopt-exact-retry" });
  assert.deepEqual(recovered, again, "exact registration ownership survives an interrupted retry receipt");
  const collision = await register("session:collision", "adopt-name-collision");
  assert.equal(collision.phase, "failed");
  if (collision.phase === "failed") assert.match(collision.message, /Another effort named Effort App.*Rename the selected Rex session/);
  assert.deepEqual(saved("Effort-App"), before, "neither retry nor collision rewrites the existing config");
});

test("session_id is the engine's key: settings know it, and config set refuses it (EFT-345)", async () => {
  const { settingProblem, storedProblems } = await import("../shared/settingsSchema.ts");
  assert.deepEqual(storedProblems("effort", { session: "qa", session_id: "session:a" }), {});
  assert.match(settingProblem("effort", "session_id", "session:b"), /managed by Effort/);
});
