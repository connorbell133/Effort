import assert from "node:assert/strict";
import { test } from "node:test";
import { gatewaySetup } from "../src/setupProbes.ts";

const claude = [
  { key: "burst.default", value: "main" },
  { key: "burst.profiles.main.agent", value: "claude" },
  { key: "burst.agents.claude.cmd", value: "claude --permission-mode auto" },
];

function probes(answers) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return answers(cmd, args) ?? { code: null, out: "", missing: true };
  };
  return { run, calls };
}

test("the gateway setup check reports the host's tools and never offers desktop credential controls", async t => {
  const path = process.env.PATH;
  const key = process.env.LINEAR_API_KEY;
  process.env.PATH = "/usr/bin:/bin";
  delete process.env.LINEAR_API_KEY;
  t.after(() => {
    process.env.PATH = path;
    if (key === undefined) delete process.env.LINEAR_API_KEY; else process.env.LINEAR_API_KEY = key;
  });
  const { run, calls } = probes((cmd, args) => {
    if (cmd === "rex") return { code: 0, out: "rex 1.0.1\n" };
    if (cmd === "gh" && args[0] === "--version") return { code: 0, out: "gh version 2.80.0\n" };
    if (cmd === "gh" && args[0] === "auth") return { code: 0, out: JSON.stringify({ hosts: { "github.com": [{ active: true, state: "success" }] } }) };
    if (cmd === "gh" && args[0] === "api") return { code: 0, out: "42\n" };
    if (cmd === "claude" && args[0] === "--version") return { code: 0, out: "2.1.0 (Claude Code)" };
    if (cmd === "claude") return { code: 0, out: '{"loggedIn":true}' };
  });
  const skills = [];
  const snapshot = await gatewaySetup(true, async () => claude, async kind => { skills.push(kind); return true; }, run);
  const state = Object.fromEntries(snapshot.items.map(item => [item.id, item.state]));
  assert.deepEqual(state, {
    rex: "ready", "rex-link": "ready", github: "ready", "github-auth": "ready",
    harness: "ready", "harness-auth": "ready", skills: "ready", linear: "optional",
  });
  assert.deepEqual(skills, ["claude"]);
  assert.equal(snapshot.canManageLinearKey, false);
  assert.equal(snapshot.canOpenSetupTerminal, false);
  assert.equal(snapshot.linearSource, "none");
  assert.ok(snapshot.items.every(item => item.action === undefined));
  assert.ok(!calls.some(call => call.includes("--show-token")));
  assert.match(snapshot.items.find(item => item.id === "linear").detail, /desktop app/);
});

test("a disconnected engine and missing tools show as needing setup, and a failed harness read stays readable", async t => {
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  t.after(() => { process.env.PATH = path; });
  const { run } = probes(() => undefined);
  const snapshot = await gatewaySetup(false, async () => { throw Error("engine stopped"); }, async () => false, run);
  const byId = Object.fromEntries(snapshot.items.map(item => [item.id, item]));
  assert.equal(byId.rex.state, "missing");
  assert.equal(byId["rex-link"].state, "unknown");
  assert.equal(byId.github.state, "missing");
  assert.equal(byId.harness.state, "unknown");
  assert.match(byId.harness.detail, /Status check unavailable/);
});

test("with no engine, the Rex link row says the engine is not running and does not send the person to Rex (EFT-277)", async t => {
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  t.after(() => { process.env.PATH = path; });
  const { run, calls } = probes(cmd => cmd === "rex" ? { code: 0, out: "rex 1.0.1\n" } : undefined);
  const stopped = await gatewaySetup("disconnected", async () => { throw Error("engine stopped"); }, async () => false, run);
  const link = stopped.items.find(item => item.id === "rex-link");
  assert.equal(link.state, "unknown");
  assert.match(link.detail, /engine on this host is not running/);
  assert.doesNotMatch(link.detail, /Open Rex/);
  assert.ok(!calls.includes("rex session list --json"), "no Rex probe for a link that has no engine");

  // An engine without Rex is a Rex problem, checked as before; a live link is verified.
  const rexDown = await gatewaySetup("rex-down", async () => [], async () => false, run);
  assert.match(rexDown.items.find(item => item.id === "rex-link").detail, /Rex server reachable/);
  const ready = await gatewaySetup("ready", async () => [], async () => false, run);
  assert.equal(ready.items.find(item => item.id === "rex-link").state, "ready");
});
