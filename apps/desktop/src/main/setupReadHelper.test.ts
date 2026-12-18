import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { Probe, RunProbe } from "@effort/gateway/node";
import { ANSWER, createHandler, MAX_LINE, PROTOCOL, READ_TIMEOUT_MS, serve } from "./setupReadHelper.ts";
import { setupAction } from "./setupActionDefinitions.ts";

const host = "github.fixture";
const sentinel = "PRIVATE_ACCOUNT_OR_TOKEN";
const request = (id: number, op: string, protocol = PROTOCOL) => ({ id, op, protocol });
const active = (state: string, error?: string) => JSON.stringify({
  hosts: { [host]: [{ active: true, state, error, login: sentinel, token: sentinel }] },
});
const version: Probe = { code: 0, out: "gh version 2.74.1-" + sentinel + "\n" + sentinel };
const versionWithSuffix: Probe = { code: 0, out: "gh version 2.74.1-beta.private-token\n" + sentinel };

function fixture(probes: Probe[]) {
  const calls: string[][] = [];
  let prepared = 0;
  const run: RunProbe = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const answer = probes[calls.length - 1];
    assert(answer, "unexpected command");
    return answer;
  };
  const deps = { prepare: async () => { prepared++; }, run, host, actionContext: {root:"/fixture/effort",home:"/fixture/home"} };
  const handle = createHandler(deps);
  return { handle, deps, calls, prepared: () => prepared };
}

const hello = { id: 1, ok: { protocol: 1, ops: ["hello", "github", "harness", "harness-identity"] } };
const cli = { state: "ready", version: "v2.74.1" };
const authCalls = [
  ["gh", "--version"],
  ["gh", "auth", "status", "--active", "--hostname", host, "--no-refresh", "--json", "hosts"],
];

test("the shared v1 fixtures describe the exact Node-to-Rune contract", async () => {
  const frames = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/rune/setup/github-read-v1.json", import.meta.url), "utf8"));
  const cases: Array<[string, Probe[]]> = [
    ["ready", [version, { code: 0, out: active("success") }, { code: 0, out: "123" }]],
    ["attention", [version, { code: 0, out: active("error", sentinel) }]],
    ["missing", [{ code: null, out: "", missing: true }]],
    ["unknown", [{ code: null, out: sentinel }]],
  ];
  for (const [name, probes] of cases) {
    const f = fixture(probes);
    assert.deepEqual(await f.handle(frames.hello.request), frames.hello.reply);
    assert.deepEqual(await f.handle(frames.github.request), frames.github[name]);
  }
});

test("negotiation and rejected inputs do not start commands or PATH discovery", async () => {
  const f = fixture([]);
  assert.deepEqual(await f.handle(request(1, "github")), { id: 1, error: "not-negotiated" });
  assert.deepEqual(await f.handle(request(1, "hello", 2)), { id: 1, error: "unsupported-version" });
  assert.deepEqual(await f.handle(request(1, "hello")), hello);
  for (const op of ["login", "terminal", "linear", "exec"]) {
    assert.deepEqual(await f.handle(request(2, op)), { id: 2, error: "unsupported-operation" });
  }
  assert.deepEqual(await f.handle({ ...request(2, "github"), host: sentinel }), { id: 2, error: "invalid-request" });
  assert.deepEqual(await f.handle({ ...request(2, "github"), command: sentinel }), { id: 2, error: "invalid-request" });
  assert.deepEqual(await f.handle({ id: sentinel, op: "github", protocol: 1 }), { id: null, error: "invalid-request" });
  assert.equal(f.prepared(), 0);
  assert.deepEqual(f.calls, []);
});

test("installed, missing and unknown CLI outcomes follow the Electron probe", async () => {
  for (const [probe, expected] of [
    [{ code: null, out: sentinel, missing: true }, "missing"],
    [{ code: null, out: sentinel }, "unknown"],
    [{ code: 0, out: "unsupported version " + sentinel }, "unknown"],
  ] as const) {
    const f = fixture([probe]);
    await f.handle(request(1, "hello"));
    const result = await f.handle(request(2, "github"));
    assert.deepEqual(result, { id: 2, ok: { cli: { state: expected, version: null }, authentication: "unknown" } });
    assert.deepEqual(f.calls, [authCalls[0]]);
    assert(!JSON.stringify(result).includes(sentinel));
  }
});

test("negotiated harness probe accepts only fixed standard kinds and commands", async () => {
  for (const kind of ["opencode", "/tmp/custom", "claude --arbitrary", "", null]) {
    const f = fixture([]);
    await f.handle(request(1, "hello"));
    assert.deepEqual(await f.handle({ ...request(2, "harness"), kind }), { id:2, error: "invalid-request" });
    assert.deepEqual(await f.handle({ ...request(3, "harness"), kind:"claude", command: sentinel }), { id:3, error:"invalid-request" });
    assert.deepEqual(f.calls, []);
    assert.equal(f.prepared(), 0);
  }
  for (const kind of ["claude", "codex"] as const) {
    const f = fixture([
      {code:0,out:kind+" version 1.23.4-private\n"+sentinel},
      {code:0,out:kind==="claude"?JSON.stringify({loggedIn:true,token:sentinel}):"Logged in\n"+sentinel},
    ]);
    await f.handle(request(1, "hello"));
    const reply = await f.handle({ ...request(2, "harness"), kind });
    const cmd=(id:string)=>setupAction(id,kind,"/fixture/effort","/fixture/home","github.com").command;
    assert.deepEqual(reply,{id:2,ok:{cli:{state:"ready",version:"v1.23.4"},authentication:"ready",kind,commands:{harness:cmd("harness"),authentication:cmd("harness-auth"),skills:cmd("skills")}}});
    assert.deepEqual(f.calls, [[kind,"--version"],kind==="claude"?[kind,"auth","status","--json"]:[kind,"login","status"]]);
    assert(!JSON.stringify(reply).includes(sentinel));
    assert.deepEqual(await f.handle(request(3,"github")),{id:3,error:"already-checked"});
  }
});

test("harness auth stays unknown after missing CLI, and long action identity is withheld", async () => {
  const f=fixture([{code:null,out:sentinel,missing:true}]);
  await f.handle(request(1,"hello"));
  const reply=await f.handle({...request(2,"harness"),kind:"codex"});
  assert("ok" in reply && "authentication" in reply.ok && reply.ok.authentication==="unknown");
  assert.deepEqual(f.calls,[["codex","--version"]]);
  for (const [kind,out] of [["codex","Not logged in"],["claude",JSON.stringify({loggedIn:false})]] as const) {
    const unauthenticated=fixture([{code:0,out:kind+" 1.23.4"},{code:0,out}]);
    await unauthenticated.handle(request(1,"hello"));
    const reply=await unauthenticated.handle({...request(2,"harness"),kind});
    assert("ok" in reply && "authentication" in reply.ok && reply.ok.authentication==="unknown");
  }
  const handle=createHandler({prepare:async()=>{},run:async(_cmd,args)=>({code:0,out:args[0]==="--version"?"codex 1.2.3":"Logged in"}),actionContext:{root:"/"+"long-path".repeat(250),home:"/fixture"}});
  await handle(request(1,"hello"));
  assert.deepEqual(await handle({...request(2,"harness"),kind:"codex"}),{id:2,ok:{cli:{state:"ready",version:"v1.2.3"},authentication:"ready",kind:"codex",commands:null}});
});

test("only fixed metadata identities may be read at startup without CLI or PATH discovery", async () => {
  for (const kind of ["claude", "codex", "custom"] as const) {
    const f = fixture([]);
    assert.deepEqual(await f.handle({...request(1,"harness-identity"),kind}),{id:1,error:"not-negotiated"});
    await f.handle(request(2,"hello"));
    assert.deepEqual(await f.handle({...request(3,"harness-identity"),kind:"custom wrapper"}),{id:3,error:"invalid-request"});
    assert.deepEqual(await f.handle({...request(3,"harness-identity"),kind,command:sentinel}),{id:3,error:"invalid-request"});
    const command=(id:string)=>setupAction(id,kind,"/fixture/effort","/fixture/home","github.com").command;
    assert.deepEqual(await f.handle({...request(4,"harness-identity"),kind}),{id:4,ok:{kind,commands:{harness:command("harness"),...(kind==="custom"?{}:{authentication:command("harness-auth"),skills:command("skills")})}}});
    assert.deepEqual(await f.handle({...request(5,"harness"),kind:"codex"}),{id:5,error:"already-checked"});
    assert.equal(f.prepared(),0);
    assert.deepEqual(f.calls,[]);
  }
});

test("the active account must succeed and the API identity must verify", async () => {
  const statuses: Array<{ probes: Probe[]; expected: string; identity: boolean }> = [
    { probes: [version, { code: 0, out: active("error", sentinel) }], expected: "attention", identity: false },
    { probes: [version, { code: 0, out: JSON.stringify({ hosts: { [host]: [
      { active: false, state: "success" }, { active: true, state: "error", error: sentinel },
    ] } }) }], expected: "attention", identity: false },
    { probes: [version, { code: 1, out: active("success") }], expected: "attention", identity: false },
    { probes: [version, { code: 0, out: "{}" }], expected: "attention", identity: false },
    { probes: [version, { code: 0, out: "{ malformed " + sentinel }], expected: "attention", identity: false },
    { probes: [version, { code: 0, out: active("success", sentinel) }], expected: "attention", identity: false },
    { probes: [version, { code: 0, out: active("success") }, { code: 1, out: sentinel }], expected: "attention", identity: true },
    { probes: [version, { code: 0, out: active("success") }, { code: 0, out: sentinel }], expected: "attention", identity: true },
    { probes: [versionWithSuffix, { code: 0, out: active("success") }, { code: 0, out: "999012345\n" }], expected: "ready", identity: true },
  ];
  for (const { probes, expected, identity } of statuses) {
    const f = fixture(probes);
    await f.handle(request(1, "hello"));
    const result = await f.handle(request(2, "github"));
    assert.deepEqual(result, { id: 2, ok: { cli, authentication: expected } });
    assert.deepEqual(f.calls, identity ? [...authCalls, ["gh", "api", "--hostname", host, "user", "--jq", ".id"]] : authCalls);
    assert.equal(f.prepared(), 1);
    assert(!JSON.stringify(result).includes(sentinel));
    assert(!JSON.stringify(result).includes("private-token"));
    assert(!JSON.stringify(result).includes("999012345"));
    assert.deepEqual(await f.handle(request(3, "github")), { id: 3, error: "already-checked" });
    assert.equal(f.prepared(), 1);
  }
});

test("malformed account shapes and exceptions yield a fixed error", async () => {
  const f = fixture([version, { code: 0, out: JSON.stringify({ hosts: { [host]: [null] } }) }]);
  await f.handle(request(1, "hello"));
  assert.deepEqual(await f.handle(request(2, "github")), { id: 2, error: "unavailable" });
  const handle = createHandler({ host, prepare: async () => { throw Error(sentinel); }, run: async () => { throw Error("must not run"); } });
  await handle(request(1, "hello"));
  assert.deepEqual(await handle(request(2, "github")), { id: 2, error: "unavailable" });
});

test("overall timeout prevents a late subprocess completion from starting account probes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (probe: Probe) => void;
  const delayed = new Promise<Probe>(resolve => { finish = resolve; });
  const calls: string[][] = [];
  const handle = createHandler({
    host, prepare: async () => {}, run: async (_cmd, args) => { calls.push(args); return delayed; },
  });
  await handle(request(1, "hello"));
  const check = handle(request(2, "github"));
  await Promise.resolve();
  assert.deepEqual(calls, [["--version"]]);
  assert.deepEqual(await handle(request(3, "github")), { id: 3, error: "already-checked" });
  t.mock.timers.tick(READ_TIMEOUT_MS);
  assert.deepEqual(await check, { id: 2, error: "timeout" });
  finish(version);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [["--version"]]);
});

test("a late PATH discovery cannot start any GitHub commands after timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: () => void;
  const prepare = new Promise<void>(resolve => { finish = resolve; });
  let calls = 0;
  const handle = createHandler({
    host, prepare: () => prepare, run: async () => { calls++; return version; },
  });
  await handle(request(1, "hello"));
  const check = handle(request(2, "github"));
  t.mock.timers.tick(READ_TIMEOUT_MS);
  assert.deepEqual(await check, { id: 2, error: "timeout" });
  finish();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});

test("stdio framing accepts split JSON, rejects overlong or invalid input, emits no raw output", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const f = fixture([version, { code: 0, out: active("success") }, { code: 0, out: "999012345" }]);
  const replies: unknown[] = [];
  output.setEncoding("utf8");
  output.on("data", chunk => {
    assert(chunk.startsWith(ANSWER));
    assert(!chunk.includes(sentinel));
    replies.push(JSON.parse(chunk.slice(ANSWER.length)));
  });
  serve(input, output, f.deps);
  input.write(sentinel.repeat(MAX_LINE));
  input.write("\n{ broken\n" + '{"id":1,');
  input.write('"protocol":1,"op":"hello"}\n');
  input.write(JSON.stringify(request(2, "github")) + "\n");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(replies, [
    { id: null, error: "invalid-request" },
    { id: null, error: "invalid-request" },
    hello,
    { id: 2, ok: { cli, authentication: "ready" } },
  ]);
  input.end();
  output.end();
});

test("a disposable subprocess speaks the same private wire with an injected runner", async () => {
  const helper = new URL("./setupReadHelper.ts", import.meta.url).href;
  const code = `
    import { serve } from ${JSON.stringify(helper)};
    const probes = ${JSON.stringify([version, { code: 0, out: active("success") }, { code: 0, out: "999012345" }])};
    serve(process.stdin, process.stdout, {
      host: ${JSON.stringify(host)}, prepare: async () => {},
      run: async () => probes.shift(),
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: {} });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdin.end([request(1, "hello"), request(2, "github")].map(v => JSON.stringify(v)).join("\n") + "\n");
  const [exit, signal] = await once(child, "close");
  assert.equal(exit, 0);
  assert.equal(signal, null);
  assert.equal(stderr, "");
  assert(!stdout.includes(sentinel));
  assert(!stdout.includes("999012345"));
  assert.deepEqual(stdout.trimEnd().split("\n").map(line => {
    assert(line.startsWith(ANSWER));
    return JSON.parse(line.slice(ANSWER.length));
  }), [
    hello,
    { id: 2, ok: { cli, authentication: "ready" } },
  ]);
});
