import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { NOTE_MAX } from "../shared/effort.ts";
import { note } from "./localCommands.ts";

const execute = promisify(execFile);
const program = `
  import { validateEngineRequest } from ${JSON.stringify(new URL("../shared/engineProtocol.ts", import.meta.url).href)};
  import { runWorkflowOperation } from ${JSON.stringify(new URL("./configEdits.ts", import.meta.url).href)};
  import { runWorkflowOperation as read } from ${JSON.stringify(new URL("./configReads.ts", import.meta.url).href)};
  const request = validateEngineRequest(JSON.parse(process.argv[1]));
  const run = ["settings", "settings.global", "notes", "project.config"].includes(request.op) ? read : runWorkflowOperation;
  console.log(JSON.stringify(await run(request.op, request.params)));
`;

function isolated(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "effort-edits-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "efforts"));
  mkdirSync(join(home, "repo"));
  for (const session of ["Fixture", "Project"]) {
    const project = session === "Project" ? { host: "local", root: join(home, "repo") } : undefined;
    writeFileSync(join(home, "efforts", session + ".json"), JSON.stringify({ session, project }));
  }
  const env = { ...process.env, HOME: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") };
  // Each request has its own process, locks and resolution caches.
  const request = async (op: string, params: object) => {
    const input = JSON.stringify({ version: 1, id: 1, op, params });
    const { stdout } = await execute(process.execPath, ["--input-type=module", "-e", program, input], { env });
    return JSON.parse(stdout);
  };
  return { env, home, request };
}

const effort = "Fixture", scope = { kind: "effort", effort };

test("scoped settings compose under concurrent writers and unset reveals inherited values", async t => {
  const { request } = isolated(t);
  const global = { kind: "global" };
  const key = "burst.profiles.ui.model";
  await request("settings.set", { scope: global, key, value: "global-model" });
  await Promise.all([
    request("settings.patch", { scope, key: "burst.profiles.ui", fields: { model: "local-model" } }),
    request("settings.set", { scope, key: "theme", value: "light" }),
  ]);
  const rows = await request("settings", { effort });
  assert.equal(rows.find((r: { key: string }) => r.key === key).value, "local-model");
  assert.equal(rows.find((r: { key: string }) => r.key === "theme").value, "light");
  const inherited = await request("settings.unset", { scope, key });
  assert.equal(inherited[0].value, "global-model");
  assert.equal(inherited[0].source, "global");
  const project = { effort: "Project" };
  await assert.rejects(request("settings.set", { scope: { kind: "effort", ...project }, key, value: "bad" }), /project-owned/);
  const saved = await request("project.config.update", { ...project, changes: { name: "Demo" } });
  assert.equal(saved.name, "Demo");
  assert.equal((await request("project.config.update", { ...project, changes: { name: null } })).name, "repo");
});

test("settings patches decode booleans, numbers and lists while preserving literal string fields", async t => {
  const { request } = isolated(t);
  const profile = "burst.profiles.ui";
  const rows = await request("settings.patch", { scope, key: profile,
    fields: { model: "007", shared: "true", skills: '["fixture-one", "fixture-two"]' } });
  const select = (key: string) => rows.find((row: { key: string }) => row.key === profile + "." + key)?.value;
  assert.equal(select("model"), "007");
  assert.equal(select("shared"), true);
  assert.deepEqual(select("skills"), ["fixture-one", "fixture-two"]);
  const policy = await request("settings.patch", { scope, key: "burst.checkout_policy", fields: { max_checkouts: "2" } });
  assert.equal(policy.find((row: { key: string }) => row.key === "burst.checkout_policy.max_checkouts")?.value, 2);
  await assert.rejects(request("settings.patch", { scope, key: profile, fields: { model: "unwritten", shared: "123" } }),
    /Invalid setting value/);
  const after = await request("settings", { effort });
  assert.equal(after.find((row: { key: string }) => row.key === profile + ".model")?.value, "007");
});

test("a whole profile is created atomically and extensions stay outside the typed settings path", async t => {
  const { request, home } = isolated(t);
  const global = { kind: "global" }, key = "burst.profiles.created";
  const profile = { agent: "claude", model: "007", shared: true, skills: ["fixture"] };
  await request("settings.set", { scope: global, key, value: JSON.stringify(profile) });
  const saved = () => JSON.parse(readFileSync(join(home, "burst.json"), "utf8")).profiles.created;
  assert.deepEqual(saved(), profile);
  await assert.rejects(request("settings.set", { scope: global, key,
    value: JSON.stringify({ ...profile, customHarnessFlag: "unapproved" }) }), /Invalid profile value/);
  await assert.rejects(request("settings.set", { scope: global, key,
    value: JSON.stringify({ ...profile, shared: "true" }) }), /Invalid profile value/);
  assert.deepEqual(saved(), profile);
  await request("settings.set", { scope: global, key, value: JSON.stringify({ agent: "codex" }) });
  assert.deepEqual(saved(), { agent: "codex" });
});

test("literal prompt text and restore use the existing global override and default", async t => {
  const { request } = isolated(t);
  const params = { effort, name: "ui.md" };
  const before = await request("prompt.read", params);
  assert.equal(before.source, "built-in");
  const written = await request("prompt.write", { ...params, text: "-\nline two\n" });
  assert.equal(written.text, "-\nline two");
  assert.equal(written.source, "global");
  assert.deepEqual(await request("prompt.write", { ...params, text: null }), before);
});

test("concurrent duplicate notes and a lost reply across restart commit exactly once", async t => {
  const { request } = isolated(t);
  const params = { effort, requestId: "__proto__", text: "-\nsecond line" };
  await Promise.all([request("notes.append", params), request("notes.append", params)]);
  const recovered = await request("notes.append", params);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].text, params.text);
  await assert.rejects(request("notes.append", { ...params, text: "different" }), /different text/);
  assert.deepEqual(await request("notes", { effort }), recovered);
  assert.equal((await request("notes.append", { ...params, requestId: "second" })).length, 2);
});

test("a note over the length every client shares is refused as an invalid request, and nothing is saved (EFT-330)", async t => {
  const { request } = isolated(t);
  const longest = "n".repeat(NOTE_MAX);
  assert.equal((await request("notes.append", { effort, requestId: "at-limit", text: longest }))[0].text, longest);
  for (const text of ["n".repeat(NOTE_MAX + 1), "b".repeat(100_000), "   "]) {
    await assert.rejects(request("notes.append", { effort, requestId: "over-" + text.length, text }), /note: some text, 4000 characters at most/);
    // Refused before the effort's state is read or locked, as the caller's mistake: an HTTP client hears 400.
    assert.throws(() => note({ name: effort }, { text }), (error: Error & { code?: string }) =>
      error.name === "EngineError" && error.code === "invalid_request");
  }
  assert.equal((await request("notes", { effort })).length, 1);
});

test("forbidden paths, scope changes and trusted settings leave files untouched", async t => {
  const { request, home } = isolated(t);
  const snapshot = () => readdirSync(home, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => [entry.name, readFileSync(join(entry.parentPath, entry.name), "utf8")]);
  const before = snapshot();
  for (const key of ["state", "burst.agents.codex.cmd", "burst.hosts", "linear.token", "burst.profiles.__proto__.model"]) {
    await assert.rejects(request("settings.set", { scope, key, value: "blocked" }), /outside the selected scope/);
  }
  await assert.rejects(request("settings.set", { scope: { kind: "global", effort }, key: "theme", value: "bad" }), /Invalid engine/);
  await assert.rejects(request("prompt.write", { effort, name: "../ui.md", text: "bad" }), /Invalid engine/);
  await assert.rejects(request("notes.append", { effort: "Missing", text: "bad", requestId: "abc" }), /configured effort/);
  assert.deepEqual(snapshot(), before);
});


test("the desktop connection writer updates only scoped routing settings", async t => {
  const { env, home, request } = isolated(t);
  const global = { kind: "global" };
  const hostFile = join(home, "burst.json");
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const set = (hosts: Record<string, string>) => execute(process.execPath, [entry, "desktop-hosts", JSON.stringify(hosts)], { env });
  await request("settings.set", { scope: global, key: "burst.profiles.ui.model", value: "kept" });
  const hosts = { studio: "https://studio.example.test", dev: "http://127.0.0.1:5199" };
  const { stdout } = await set(hosts);
  assert.deepEqual(JSON.parse(stdout), { ok: true });
  const saved = () => JSON.parse(readFileSync(hostFile, "utf8"));
  assert.deepEqual(saved(), { hosts, profiles: { ui: { model: "kept" } } });
  await assert.rejects(set({ studio: "http://studio.example.test" }), /Invalid desktop connection URL/);
  await assert.rejects(set({ local: "https://studio.example.test" }), /Invalid desktop connection/);
  assert.deepEqual(saved().hosts, hosts);
  await assert.rejects(request("settings.set", { scope: global, key: "burst.hosts", value: "{}" }), /outside the selected scope/);
});

test("the local editor operations change keys the scoped settings operations refuse", async t => {
  const { home, request } = isolated(t);
  const global = { kind: "global" };
  const key = "burst.agents.claude.cmd";
  await assert.rejects(request("settings.set", { scope: global, key, value: "claude --custom" }), /outside the selected scope/);
  const rows = await request("settings.editor.set", { scope: global, key, value: "claude --custom" });
  assert.equal(rows.find((r: { key: string }) => r.key === key).value, "claude --custom");
  assert.equal(JSON.parse(readFileSync(join(home, "burst.json"), "utf8")).agents.claude.cmd, "claude --custom");
  await request("settings.editor.patch", { scope: global, key: "burst.agents.claude", fields: { cmd: "claude --patched" } });
  assert.equal(JSON.parse(readFileSync(join(home, "burst.json"), "utf8")).agents.claude.cmd, "claude --patched");
  const unset = await request("settings.editor.unset", { scope: global, key });
  assert.notEqual(unset.find((r: { key: string }) => r.key === key)?.value, "claude --patched");
});

test("max parallel checkouts: a malformed cap is refused on every write route, not saved as no cap (EFT-257)", async t => {
  const { home, request } = isolated(t);
  const global = { kind: "global" };
  const key = "burst.checkout_policy.max_checkouts";
  const file = () => JSON.parse(readFileSync(join(home, "efforts", effort + ".json"), "utf8"));
  for (const value of ["-1", "1.5", "1e20"]) {
    await assert.rejects(request("settings.set", { scope, key, value }), /expected a whole number 0 or more, 0 for no cap/, value);
    await assert.rejects(request("settings.set", { scope: global, key, value }), /expected a whole number 0 or more, 0 for no cap/, value);
    await assert.rejects(request("settings.editor.set", { scope, key, value }), /expected a whole number 0 or more, 0 for no cap/, value);
    await assert.rejects(request("settings.patch", { scope, key: "burst.checkout_policy", fields: { max_checkouts: value } }), /expected a whole number 0 or more, 0 for no cap/, value);
  }
  await assert.rejects(request("settings.set", { scope, key, value: "abc" }), /Invalid setting value/);
  assert.equal(file().burst, undefined);
  for (const value of ["0", "1", "12"]) {
    const rows = await request("settings.set", { scope, key, value });
    assert.equal(rows.find((r: { key: string }) => r.key === key).value, Number(value));
  }
  // An unrelated edit beside a hand-written bad cap still saves; the cap is reported, not rewritten.
  writeFileSync(join(home, "efforts", effort + ".json"), JSON.stringify({ session: effort, burst: { checkout_policy: { max_checkouts: -1 } } }));
  await request("settings.set", { scope, key: "burst.checkout_policy.mode", value: "ask" });
  assert.deepEqual(file().burst.checkout_policy, { max_checkouts: -1, mode: "ask" });
});

test("a harness override refused in the scoped API says where it can be changed (EFT-258)", async t => {
  const { request } = isolated(t);
  for (const target of [scope, { kind: "global" }])
    await assert.rejects(request("settings.set", { scope: target, key: "burst.agents.claude.cmd", value: "claude --x" }),
      /outside the selected scope: harness commands and flags change only in the Effort desktop app or with rex-effort config set/);
  await assert.rejects(request("settings.set", { scope, key: "state", value: "x" }), /^Error: This setting is outside the selected scope\.$/m);
});

test("a Project setup save carries the setup it was based on, and a stale one is refused over the wire (EFT-290)", async t => {
  const { request } = isolated(t);
  const project = { effort: "Project" };
  const loaded = (await request("project.config", project)).setup_revision;
  const newer = await request("project.config.update", { ...project, changes: { name: "B" }, setup_revision: loaded });
  await assert.rejects(request("project.config.update", { ...project, changes: { name: "A" }, setup_revision: loaded }),
    /changed elsewhere after this form loaded/);
  assert.equal((await request("project.config", project)).name, "B");
  await request("project.config.update", { ...project, changes: { name: "A" }, setup_revision: newer.setup_revision });
  assert.equal((await request("project.config", project)).name, "A");
  // Clients from before EFT-290 send no revision and are not checked; a malformed one is refused before dispatch.
  await request("project.config.update", { ...project, changes: { name: "C" } });
  await assert.rejects(request("project.config.update", { ...project, changes: { name: "D" }, setup_revision: "stale" }),
    /setup_revision|invalid/i);
});

test("the owner tells every client after a settings or project setup save (EFT-290, EFT-307)", { timeout: 30_000 }, async t => {
  const { env } = isolated(t);
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const socket = join(env.REX_EFFORT_STATE, "engine.sock");
  mkdirSync(env.REX_EFFORT_STATE, { recursive: true });
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");
  const child = spawn(process.execPath, [entry, "serve"], {
    env: { ...env, REX_EFFORT_ENGINE_SOCKET: socket }, stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => { child.kill(); });
  const events: string[] = [];
  const next = async (matches: (message: any) => boolean) => {
    for (;;) {
      const row = await lines.next();
      assert.equal(row.done, false, stderr);
      const message = JSON.parse(row.value);
      if (message.event?.event) events.push(message.event.event);
      if (matches(message)) return message;
    }
  };
  const request = async (id: number, op: string, params: object) => {
    child.stdin.write(JSON.stringify({ version: 1, id, op, params }) + "\n");
    const reply = await next(message => message.id === id);
    assert.ok(reply.result, String(reply.error ?? stderr));
    return reply.result;
  };
  // The owner pushes the event before its reply, so each is in `events` once the reply is in.
  await request(1, "settings.set", { scope, key: "theme", value: "light" });
  assert.deepEqual(events, ["effort.config_changed"]);
  await request(2, "project.config.update", { effort: "Project", changes: { name: "Saved" } });
  await request(3, "settings", { effort });
  assert.equal(events.filter(event => event === "effort.config_changed").length, 2, "a read tells nobody");
});

test("a profile name the engine refuses names its rule on every write route, never the key (EFT-291)", async t => {
  const { home, request } = isolated(t);
  const global = { kind: "global" };
  // The settings routes' envelope already takes only word keys (a/b never reaches them); the name rule adds the rest.
  const long = "x".repeat(65);
  await assert.rejects(request("settings.editor.set", { scope: global, key: `burst.profiles.${long}`, value: '{"agent":"claude"}' }), /Profile name "x+": 64 characters at most/);
  await assert.rejects(request("settings.editor.patch", { scope, key: `burst.profiles.${long}`, fields: { agent: "claude" } }), /64 characters at most/);
  await assert.rejects(request("settings.editor.set", { scope: global, key: `burst.agents.${long}`, value: '{"cmd":"x"}' }), /Harness name "x+": 64 characters at most/);
  await assert.rejects(request("settings.editor.set", { scope: global, key: "burst.profiles.__proto__", value: '{"agent":"claude"}' }), /invalid config key/);
  const project = { effort: "Project", changes: {} as Record<string, string | null> };
  for (const [name, why] of [["a/b", /Profile name "a\/b": Letters, digits/], ["__proto__", /Profile name "__proto__": __proto__ is a reserved name/],
    ["orchestrator", /reserved for the effort's own orchestrator/], ["x".repeat(500), /64 characters at most/]] as const)
    await assert.rejects(request("project.config.update", { ...project, changes: { [`burst.profiles.${name}`]: '{"agent":"claude"}' } }), why, name);
  assert.equal(readdirSync(join(home)).includes("burst.json"), false);
  // An existing name is still edited, and a refused name never reached a file.
  const saved = await request("project.config.update", { ...project, changes: { "burst.profiles.qa-1": '{"agent":"claude"}' } });
  assert.deepEqual(saved.burst.profiles["qa-1"], { agent: "claude" });
});

test("profile prompt, folder and lists are refused when they can't work, on every write route (EFT-308)", async t => {
  const { home, request } = isolated(t);
  const global = { kind: "global" };
  const refusals: Array<[string, string, RegExp]> = [
    ["burst.profiles.ui.prompt", "../../etc/passwd", /Profile ui prompt: A file name in the prompts folder/],
    ["burst.profiles.ui.prompt", "/etc/passwd", /not a path/],
    ["burst.profiles.ui.prompt", "~/x.md", /not a path/],
    ["burst.profiles.ui.dir", "relative/dir", /Profile ui dir: An absolute folder/],
    ["burst.profiles.ui.dir", "/tmp/../etc", /Without “\.\.”/],
    ["burst.profiles.ui.skills", '["a","b","a"]', /Profile ui skills: Listed more than once: a/],
    ["burst.profiles.ui.skills", '["a",""]', /An item is empty/],
    ["burst.checkout_policy.pinned", '["/x","/x"]', /Checkout policy pinned: Listed more than once: \/x/],
    ["burst.checkout_policy.protected", '["main","main"]', /Listed more than once: main/],
  ];
  for (const [key, value, why] of refusals) {
    for (const target of [scope, global])
      await assert.rejects(request("settings.editor.set", { scope: target, key, value }), why, `${key}=${value}`);
    await assert.rejects(request("project.config.update", { effort: "Project", changes: { [key]: value } }), why, `project ${key}=${value}`);
  }
  await assert.rejects(request("settings.patch", { scope, key: "burst.profiles.ui", fields: { dir: "relative" } }), /An absolute folder/);
  await assert.rejects(request("settings.set", { scope, key: "burst.profiles.qa", value: '{"agent":"claude","prompt":"../x"}' }), /Profile qa prompt/);
  assert.equal(readdirSync(home).includes("burst.json"), false);
  // What works: a file name, an absolute or home folder (made when missing), lists without repeats.
  for (const [key, value] of [["burst.profiles.ui.prompt", "mine.md"], ["burst.profiles.ui.dir", "~/proofs"],
    ["burst.profiles.ui.dir", "/nonexistent/qa"], ["burst.profiles.ui.skills", '["a","b"]'], ["burst.checkout_policy.pinned", '["/x","/y"]']])
    await request("settings.editor.set", { scope: global, key, value });
  // A value saved before the rules is reported in settings, and an unrelated edit of that profile still saves.
  writeFileSync(join(home, "efforts", effort + ".json"), JSON.stringify({ session: effort, burst: { profiles: { ui: { prompt: "../x" } } } }));
  const rows = await request("settings.patch", { scope, key: "burst.profiles.ui", fields: { model: "opus" } });
  assert.match(rows.find((r: { key: string }) => r.key === "burst.profiles.ui.prompt").problem, /not a path/);
});

test("an effort override of a global profile saved before the name rule is not refused as a new name", async t => {
  const { home, request } = isolated(t);
  const long = "x".repeat(65);
  writeFileSync(join(home, "burst.json"), JSON.stringify({ profiles: { [long]: { agent: "claude" } } }));
  const rows = await request("settings.editor.patch", { scope, key: `burst.profiles.${long}`, fields: { model: "opus" } });
  assert.equal(rows.find((r: { key: string }) => r.key === `burst.profiles.${long}.model`).value, "opus");
  await assert.rejects(request("settings.editor.patch", { scope, key: `burst.profiles.${"y".repeat(65)}`, fields: { model: "opus" } }), /64 characters at most/);
});

test("a project override of a global profile saved before the name rule is not refused as a new name", async t => {
  const { home, request } = isolated(t);
  const long = "x".repeat(65);
  writeFileSync(join(home, "burst.json"), JSON.stringify({ profiles: { [long]: { agent: "claude" } } }));
  const saved = await request("project.config.update", { effort: "Project", changes: { [`burst.profiles.${long}.model`]: "opus" } });
  assert.equal(saved.burst.profiles[long].model, "opus");
  await assert.rejects(request("project.config.update", { effort: "Project", changes: { [`burst.profiles.${"y".repeat(65)}.model`]: "opus" } }), /64 characters at most/);
});

test("a new profile or harness name must differ by more than case from a known one, on every write route", async t => {
  const { home, request } = isolated(t);
  const global = { kind: "global" };
  // The starter has profile ui and harness codex; UI beside ui would read as one profile in every list.
  await assert.rejects(request("settings.editor.set", { scope: global, key: "burst.profiles.UI", value: '{"agent":"claude"}' }), /Profile name "UI": A profile named ui already exists; names must differ by more than case/);
  await assert.rejects(request("settings.editor.patch", { scope, key: "burst.profiles.Backend", fields: { agent: "claude" } }), /A profile named backend already exists/);
  await assert.rejects(request("settings.editor.set", { scope: global, key: "burst.agents.Codex", value: '{"cmd":"x"}' }), /Harness name "Codex": A harness named codex already exists/);
  await assert.rejects(request("project.config.update", { effort: "Project", changes: { "burst.profiles.UI": '{"agent":"codex"}' } }), /A profile named ui already exists/);
  assert.equal(readdirSync(home).includes("burst.json"), false);
  // A project profile added under one case is matched under another too, and the profile itself still edits.
  await request("project.config.update", { effort: "Project", changes: { "burst.profiles.qa": '{"agent":"claude"}' } });
  await assert.rejects(request("project.config.update", { effort: "Project", changes: { "burst.profiles.QA.agent": '"codex"' } }), /A profile named qa already exists/);
  const saved = await request("project.config.update", { effort: "Project", changes: { "burst.profiles.ui.agent": '"codex"' } });
  assert.equal(saved.burst.profiles.ui.agent, "codex");
});

test("a profile or harness that exists is edited by its name even while member efforts conflict (PR 298 review)", async t => {
  const { env, home, request } = isolated(t);
  const root = join(home, "repo");
  // Two member efforts disagree on backend.model, and one holds a legacy profile named UI from before the case rule.
  writeFileSync(join(home, "efforts", "Project.json"), JSON.stringify({ session: "Project", project: { host: "local", root }, burst: { profiles: { backend: { model: "one" } } } }));
  writeFileSync(join(home, "efforts", "Other.json"), JSON.stringify({ session: "Other", project: { host: "local", root }, burst: { profiles: { backend: { model: "two" }, UI: { model: "old" } } } }));
  // `rex-effort config set` on the effort (the settings routes then list rows, which the conflict itself refuses).
  const cli = `import {config} from ${JSON.stringify(new URL("./localCommands.ts", import.meta.url).href)};
    import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    config(loadConfig("Project"), {op:"set",key:"burst.agents.codex.cmd",value:"codex --fast"});`;
  await execute(process.execPath, ["--input-type=module", "-e", cli], { env });
  assert.equal(JSON.parse(readFileSync(join(home, "efforts", "Project.json"), "utf8")).burst.agents.codex.cmd, "codex --fast");
  const saved = await request("project.config.update", { effort: "Project", changes: { "burst.profiles.UI.model": '"new"' } });
  assert.equal(saved.burst.profiles.UI.model, "new");
  await assert.rejects(request("project.config.update", { effort: "Project", changes: { "burst.profiles.Ui.model": '"x"' } }), /names must differ by more than case/);
});

test("a whole profile or harness map is held to the name rule name by name (PR 298 review)", async t => {
  const { env, home, request } = isolated(t);
  for (const [map, why] of [['{"UI":{"agent":"codex"}}', /Profile name "UI": A profile named ui already exists/],
    ['{"qa":{"agent":"codex"},"QA":{"agent":"claude"}}', /names must differ by more than case/],
    [`{"${"x".repeat(65)}":{"agent":"codex"}}`, /64 characters at most/]] as const)
    await assert.rejects(request("project.config.update", { effort: "Project", changes: { "burst.profiles": map } }), why, map);
  const cli = (args: object) => execute(process.execPath, ["--input-type=module", "-e", `import {config} from ${JSON.stringify(new URL("./localCommands.ts", import.meta.url).href)};
    import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    config(loadConfig("Fixture"), ${JSON.stringify(args)});`], { env });
  await assert.rejects(cli({ op: "patch", key: "burst.agents", value: '{"Codex":{"cmd":"x"}}' }), /Harness name "Codex": A harness named codex already exists/);
  await assert.rejects(cli({ op: "set", key: "burst.profiles", value: '{"Backend":{"agent":"claude"}}' }), /A profile named backend already exists/);
  // Names that exist, or are new and distinct, still save as a map.
  const saved = await request("project.config.update", { effort: "Project", changes: { "burst.profiles": '{"ui":{"agent":"codex"},"qa":{"agent":"claude"}}' } });
  assert.equal(saved.burst.profiles.ui.agent, "codex");
  assert.equal(saved.burst.profiles.qa.agent, "claude");
  assert.equal(JSON.parse(readFileSync(join(home, "efforts", "Fixture.json"), "utf8")).burst, undefined);
});

test("a settings write to a name that is not an effort says which name and why (EFT-347)", async t => {
  const { home, request } = isolated(t);
  for (const op of ["settings.set", "settings.editor.set"])
    await assert.rejects(request(op, { scope: { kind: "effort", effort: "qa-s1-nope" }, key: "burst.checkout_policy.max_checkouts", value: "3" }),
      /"qa-s1-nope" is not a configured effort: pick an effort, or make that Rex session one with rex-effort init/, op);
  assert.deepEqual(readdirSync(join(home, "efforts")).sort(), ["Fixture.json", "Project.json"]);
});
