import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeSetting, settingProblem, storedProblems, unsetProblem } from "./settingsSchema.ts";

const starter = JSON.parse(readFileSync(new URL("../../../../starter/burst.json", import.meta.url), "utf8"));

test("the built-in defaults and the starter pass the schema they are judged by", async () => {
  // core.ts reads the Effort home at import; a temporary one keeps this test off the machine's own files.
  process.env.REX_EFFORT_HOME ??= "/nonexistent-effort-home";
  const { defaults } = await import("../engine/core.ts");
  const { hosts: _hosts, bridgeNames: _names, ...perEffort } = starter;
  assert.deepEqual(storedProblems("effort", { session: "Fixture", ...defaults, burst: perEffort }), {});
  assert.deepEqual(storedProblems("global", starter), {});
  assert.deepEqual(storedProblems("global", { ...starter, hosts: { studio: "https://studio.example.ts.net" }, bridgeNames: ["a.example"] }), {});
});

test("config refuses an unknown key, naming the settings it is close to (EFT-301)", () => {
  assert.equal(settingProblem("effort", "nudges", "lots"), "no setting named nudges; did you mean burst.nudges, nudge_max or nudge_after?");
  assert.equal(settingProblem("effort", "nudge_aftr", 5), "no setting named nudge_aftr; did you mean nudge_after, nudge_max or burst.nudges?");
  assert.equal(settingProblem("effort", "burst.profiles.ui.modle", "x"), "");  // a profile's own harness flag
  assert.equal(settingProblem("effort", "burst.checkout_policy.maxcheckouts", 2),
    "no setting named burst.checkout_policy.maxcheckouts; did you mean burst.checkout_policy.max_checkouts?");
  assert.equal(settingProblem("global", "chekcs.pr", ["pr"]), "no setting named chekcs.pr; did you mean checks?");
  assert.match(settingProblem("effort", "zzz", 1), /^no setting named zzz$/);
});

test("config refuses a value of the wrong type or out of range", () => {
  assert.equal(settingProblem("effort", "nudge_after", -5), "nudge_after: expected a whole number from 1 to 604800 (got -5)");
  assert.equal(settingProblem("effort", "nudge_after", "abc"), 'nudge_after: expected a whole number from 1 to 604800 (got "abc")');
  assert.match(settingProblem("effort", "nudge_after", 1e20), /^nudge_after: expected a whole number/);
  assert.match(settingProblem("effort", "nudge_max", 1.5), /expected a whole number from 0/);
  assert.equal(settingProblem("effort", "nudge_after", 90), "");
  assert.equal(settingProblem("effort", "pr_poll_seconds", 0), "");
  assert.match(settingProblem("effort", "auto_detach", "yes"), /expected true or false/);
  assert.match(settingProblem("effort", "ticket", "(["), /not a valid regular expression/);
  assert.match(settingProblem("effort", "port_range", [5000, 4000]), /first no higher than last/);
  assert.match(settingProblem("effort", "roles", [{ match: "^svc", role: "server" }]), /item 1: role: no role 'server'/);
  assert.match(settingProblem("effort", "burst.profiles.ui.place", "home"), /no place 'home'; places: worktree, dir/);
  assert.match(settingProblem("effort", "burst.profiles.ui.skills", "a,b"), /expected a list of text/);
  assert.match(settingProblem("effort", "burst.checkout_policy", { max_checkouts: -1 }), /burst.checkout_policy.max_checkouts: expected a whole number 0 or more/);
  assert.match(settingProblem("global", "agents.claude.kind", "gpt"), /no kind 'gpt'; kinds: claude, codex, opencode/);
  assert.equal(settingProblem("global", "texts.finish_commands.pr_body", "body"), "");
  assert.equal(settingProblem("effort", "recorder", null), "");
  assert.equal(settingProblem("effort", "recorder.auto", true), "");
});

test("keys the engine owns, old names and global-only keys are refused where they don't belong", () => {
  assert.match(settingProblem("effort", "session", "nope"), /^session is managed by Effort/);
  assert.match(settingProblem("effort", "project_lead", "x"), /managed by Effort/);
  assert.match(unsetProblem("effort", "session"), /managed by Effort/);
  assert.equal(unsetProblem("effort", "nudges"), "", "a stray key can always be removed");
  assert.equal(settingProblem("effort", "pr_cache_seconds", 30), "pr_cache_seconds is now called pr_poll_seconds");
  assert.match(settingProblem("effort", "burst.hosts", { a: "https://a.ts.net" }), /a global setting: set it with --global/);
  assert.equal(settingProblem("global", "hosts", { a: "https://a.ts.net" }), "");
  // One entry of a global-only setting is global only too.
  assert.equal(settingProblem("effort", "burst.hosts.studio", "https://s.ts.net"), "burst.hosts: a global setting: set it with --global");
  assert.equal(settingProblem("global", "hosts.studio", "https://s.ts.net"), "");
});

test("a stored file's problems are listed by key, and the engine's own keys are not judged", () => {
  assert.deepEqual(storedProblems("effort", {
    session: "S", _provisioning: { requestId: "r" }, project: { host: "local", root: "/r" }, orchestrators: ["O"],
    nudge_after: "abc", nudges: "lots", burst: { profiles: { ui: { shared: "yes" } }, hosts: {} },
  }), {
    nudge_after: "expected a whole number from 1 to 604800",
    nudges: "not a setting; did you mean burst.nudges, nudge_max or nudge_after?",
    "burst.profiles.ui.shared": "expected true or false",
    "burst.hosts": "a global setting: set it with --global",
  });
});

test("text from a command line decodes to the type the key takes", () => {
  assert.deepEqual(decodeSetting("effort", "nudge_after", "90"), { value: 90, problem: "" });
  assert.deepEqual(decodeSetting("effort", "kickoff", "true"), { value: "true", problem: "" });
  assert.deepEqual(decodeSetting("effort", "burst.profiles.ui.model", "007"), { value: "007", problem: "" });
  assert.deepEqual(decodeSetting("effort", "kickoff", "plain words"), { value: "plain words", problem: "" });
  assert.deepEqual(decodeSetting("effort", "kickoff", '"quoted"'), { value: "quoted", problem: "" });
  assert.deepEqual(decodeSetting("effort", "kickoff", '"quoted"', true), { value: '"quoted"', problem: "" });
  assert.match(decodeSetting("effort", "nudge_after", '"abc"').problem, /expected a whole number/);
  assert.match(decodeSetting("effort", "nudge_after", "1e20").problem, /expected a whole number/);
});
