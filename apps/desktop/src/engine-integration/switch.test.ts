import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unframe } from "../../../../engine/node/src/adapters/harness/appserver.ts";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";
import type { Bag } from "../../../../engine/node/src/engine/core.ts";
import { address } from "../../../../engine/node/src/engine/supervisor.ts";
import { actions, record, updateState } from "../../../../engine/node/src/engine/core.ts";
import { move } from "../../../../engine/node/src/engine/switch.ts";

test("a switch to a harness that cannot use a launched skill is refused before anything is touched", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-switch-"))),
    home = join(dir, "home"),
    work = join(dir, "work"),
    skill = join(home, ".claude/skills/proof"),
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    state = join(dir, "state.json"),
    log = join(dir, "rex-calls");
  try {
    mkdirSync(skill, { recursive: true });
    mkdirSync(work);
    writeFileSync(join(skill, "SKILL.md"), "---\nname: proof\ndescription: prove it\n---\n");
    writeFileSync(
      config,
      JSON.stringify({ session: "session:fixture", state, burst: { agents: { codex: { cmd: "codex", kind: "codex" } } } }),
    );
    const record = { name: "proof", spec: "proof", path: skill, source: join(home, ".claude/skills"), scope: "config", delivery: "plugin", seen: null };
    const before = JSON.stringify({
      spawned: { [bid]: { name: "blk", dir: work, profile: "backend", kind: "claude", agent: "claude", skills: [record] } },
    });
    writeFileSync(state, before);
    const fake = join(dir, "rex");
    writeFileSync(
      fake,
      `#!${process.execPath}
      const args=process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
      const block={block:{block_id:${JSON.stringify(bid)},creator_name:"com.superlogical.terminal",label:"bursts/blk",placement:"detached"},
        status:{records:[{app:"claude",state:"idle"}]},process:{foreground:{name:"claude",cwd:${JSON.stringify(work)}}}};
      console.log(JSON.stringify(args[0]==="do"?{blocks:[block],view:{windows:[]}}:{}));`,
    );
    chmodSync(fake, 0o700);
    const program = `import {launchCommand} from ${JSON.stringify(new URL("../../../../engine/node/src/engine/launch.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("../../../../engine/node/src/engine/core.ts", import.meta.url).href)};
      try { await launchCommand("switch",{name:"blk",agent:"codex",without_skill:process.argv.slice(1)},loadConfig(${JSON.stringify(config)}),true); }
      catch (e) { console.log("ERROR " + e.message); }`;
    const run = async (...args: string[]) =>
      (
        await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program, ...args], {
          env: { PATH: dir, HOME: home, REX_EFFORT_HOME: join(home, ".rex-effort"), REX_EFFORT_STATE: dir },
        })
      ).stdout;
    const calls = () => readFileSync(log, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)[0]);

    const refused = await run();
    assert.match(refused, /ERROR skill 'proof' .* is not available to codex \(harness codex\).*--without-skill proof/s);
    assert.deepEqual([...new Set(calls())], ["do"]); // read the session; no escape, no window, no api call
    assert.equal(readFileSync(state, "utf8"), before); // no generation, transcript or record changed

    // The same folder, now linked where Codex looks: the skill check passes and the switch goes on (here it stops
    // later, at Codex's daemon, which the fixture does not run).
    mkdirSync(join(home, ".agents/skills"), { recursive: true });
    symlinkSync(skill, join(home, ".agents/skills/proof"));
    const passed = await run();
    assert.doesNotMatch(passed, /not available/);
    assert.match(passed, /ERROR Codex could not start a thread/);
    // Or, instead, leave it out for this one run: the saved state still lists it.
    rmSync(join(home, ".agents/skills/proof"));
    assert.doesNotMatch(await run("proof"), /not available/);
    assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).spawned[bid].skills, [record]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [agent, orchestrator, hosted, uncertainSwap] of [
  ["codex", false], ["codex", true], ["claude", true], ["claude-lean", true], ["opencode", true],
  ["opencode", true, true],
  ["opencode", true, false, true],
] as const) {
test(uncertainSwap ? "a lost Rex swap reply leaves both the original and replacement blocks recoverable"
  : hosted ? "a failed hosted switch leaves the original terminal recoverable from CLI and desktop"
  : `switch to ${agent} preserves skills and delivers the ${orchestrator ? "orchestrator" : "agent"} prompt`, async () => {
  // A short root: a Unix socket path is limited to about 104 bytes.
  const dir = realpathSync(mkdtempSync("/tmp/rxsw-")),
    home = join(dir, "h"),
    work = join(dir, "work"),
    skill = join(home, ".claude/skills/proof"),
    bid = "block:" + randomUUID(),
    replacement = "block:" + randomUUID(),
    config = hosted ? join(home, ".rex-effort", "efforts", "fixture.json") : join(dir, "effort.json"),
    state = join(dir, "state.json"),
    rexLog = join(dir, "rex-calls");
  const daemonSeen: { method: string; params: Bag }[] = [],
    started: string[][] = [],
    stubs: ChildProcess[] = [];
  const servers: Server[] = [];
  let stopHost: (() => Promise<void>) | undefined;
  let failTrial = Boolean(hosted), rollbacks = 0;
  try {
    mkdirSync(skill, { recursive: true });
    mkdirSync(work);
    if (hosted) mkdirSync(join(home, ".rex-effort", "efforts"), { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "---\nname: proof\ndescription: prove it\n---\n");
    mkdirSync(join(home, ".agents/skills"), { recursive: true });
    symlinkSync(skill, join(home, ".agents/skills/proof")); // the user's explicit, shared install
    const codex = { cmd: "codex", kind: "codex", thread: { approvalPolicy: "never" }, resume: "/bin/sh -c 'exec sleep 60' stub {thread}" };
    writeFileSync(config, JSON.stringify({ session: "session:fixture", state, orchestrator: orchestrator ? "blk" : null,
      burst: { agents: { codex }, ...(agent === "claude-lean" ? { texts: {
        switch_orchestrator: "Custom switch. You are the orchestrator of Rex session {session} in {checkout}. Read {handoff}. Skills: {skills}.",
      } } : {}) } }));
    const record = { name: "proof", spec: "proof", path: skill, source: join(home, ".claude/skills"), scope: "config", delivery: "plugin", seen: null };
    writeFileSync(
      state,
      JSON.stringify({
        spawned: { [bid]: { name: "blk", dir: work, profile: "backend", kind: "claude", agent: "claude", model: "opus", model_source: "profile", skills: [record] } },
        transcripts: { [bid]: { session_id: "old-claude", transcript_path: join(dir, "old.jsonl"), kind: "claude" } },
      }),
    );

    // The block's supervisor, speaking its JSON-line protocol: it runs the replacement argv (the resume line, a
    // shell stub) and, like the real one, commits only when the state names this switch's generation.
    let trial: ChildProcess | null = null;
    servers.push(
      await listen(address(uncertainSwap ? replacement : bid, true), (peer) => {
        let buf = "",
          decision: string[] = [];
        peer.on("data", (d) => {
          buf += d;
          for (let i; (i = buf.indexOf("\n")) >= 0; ) {
            const m = JSON.parse(buf.slice(0, i));
            buf = buf.slice(i + 1);
            const reply = (o: Bag) => peer.write(JSON.stringify(o) + "\n");
            if (m === "status") reply({ running: true });
            else if (m === "prepare") reply({ prepared: !failTrial && (agent !== "codex" || !!trial && trial.exitCode === null) });
            else if (m === "commit") {
              const st = JSON.parse(readFileSync(decision[0]!, "utf8"));
              reply({ committed: st.generation?.[bid] === decision[1] });
            } else if (m === "rollback") { rollbacks++; reply({ committed: false }); }
            else if (m.argv) {
              started.push(m.argv);
              if (agent.startsWith("claude")) {
                const st = JSON.parse(readFileSync(state, "utf8"));
                st.starting[m.decision[1]] = { session_id: "claude-new", transcript_path: join(dir, "claude.jsonl") };
                writeFileSync(state, JSON.stringify(st));
              }
              decision = m.decision;
              if (agent === "codex") {
                trial = spawn(m.argv[0], m.argv.slice(1), { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } });
                stubs.push(trial);
              }
              reply({ started: true });
            }
          }
        });
      }),
    );

    // Codex's app-server daemon at its control socket: initialize, thread/start, turn/start.
    const sock = join(home, ".codex/app-server-control");
    mkdirSync(sock, { recursive: true, mode: 0o700 });
    servers.push(
      await listen(join(sock, "app-server-control.sock"), (peer) => {
        let head = true,
          buf: Buffer = Buffer.alloc(0);
        peer.on("data", (d: Buffer) => {
          buf = Buffer.concat([buf, d]);
          if (head) {
            const end = buf.indexOf("\r\n\r\n");
            if (end < 0) return;
            buf = buf.subarray(end + 4);
            head = false;
            peer.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
          }
          const { frames, rest } = unframe(buf);
          buf = rest;
          for (const [, payload] of frames) {
            const m = JSON.parse(payload.toString());
            if (m.id === undefined) continue;
            daemonSeen.push({ method: m.method, params: m.params });
            const result =
              m.method === "initialize" ? { userAgent: "codex-fixture/1.0.0", codexHome: join(home, ".codex") }
              : m.method === "thread/start" ? { thread: { id: "thr-new", path: join(dir, "rollout.jsonl") } }
              : { turn: { id: "turn-1", status: "inProgress", items: [] } };
            const text = Buffer.from(JSON.stringify({ id: m.id, result }));
            peer.write(Buffer.concat([Buffer.from([0x81, text.length < 126 ? text.length : 126]), ...(text.length < 126 ? [] : [Buffer.from([text.length >> 8, text.length & 255])]), text]));
          }
        });
      }),
    );

    const fake = join(dir, "rex");
    writeFileSync(
      fake,
      `#!${process.execPath}
      const args=process.argv.slice(2);
      const fs=require("node:fs");
      fs.appendFileSync(${JSON.stringify(rexLog)},JSON.stringify(args)+"\\n");
      const block={block:{block_id:${JSON.stringify(bid)},creator_name:"com.superlogical.terminal",label:"bursts/blk",placement:${JSON.stringify(uncertainSwap ? "placed" : "detached")}},
        status:{records:[{app:"claude",state:"idle"}]},process:{foreground:{name:"claude",cwd:${JSON.stringify(work)}}}};
      const view={windows:[{window_id:"window:incumbent",layers:[{blocks:[block.block]}]}]};
      let out={};
      if(args.includes("--all")) {
        const {fifo}=JSON.parse(args.at(-1));
        require("node:readline").createInterface({input:fs.createReadStream(fifo)}).on("line",line=>{
          const q=JSON.parse(line);
          const result=q.method==="session.list" ? {sessions:[{session_id:"session:fixture",label:"session:fixture"}]}
            : q.op==="snap" ? {sid:"session:fixture",blocks:[block],view:{windows:[]}} : {};
          console.log(JSON.stringify({id:q.id,result}));
        });
        return;
      }
      if(args[0]==="do") out={sid:"session:fixture",blocks:[block],view};
      else if(args[0]==="window"&&args[1]==="new") out={block_ids:[${JSON.stringify(replacement)}]};
      else if(args[0]==="session"&&args[1]==="inspect") out=view;
      else if(args.includes("session.swap_blocks")&&${Boolean(uncertainSwap)}) {console.error("Rex reply was lost");process.exit(1);}
      else if(args.includes("process")) out={foreground:{name:"sh"}};
      else if(args.includes("format")) out={content:""};
      else if(args.includes("program_status")) out={records:[{app:${JSON.stringify(agent.startsWith("claude") ? "claude" : agent)},state:"idle"}]};
      console.log(JSON.stringify(out));`,
    );
    chmodSync(fake, 0o700);
    const program = `import {launchCommand} from ${JSON.stringify(new URL("../../../../engine/node/src/engine/launch.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("../../../../engine/node/src/engine/core.ts", import.meta.url).href)};
      await launchCommand("switch",{name:"blk",agent:${JSON.stringify(agent)}},loadConfig(${JSON.stringify(config)}),true);`;
    const env = { PATH: hosted ? `${dir}:/usr/bin:/bin` : dir, HOME: home, REX_EFFORT_HOME: join(home, ".rex-effort"), REX_EFFORT_STATE: dir };
    if (uncertainSwap) {
      await assert.rejects(() => promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env }), error => {
        const text = String(error);
        return text.includes(bid) && text.includes(replacement) && text.includes("Rex did not confirm the terminal swap");
      });
      const retained = JSON.parse(readFileSync(state, "utf8"));
      assert.equal(retained.transcripts[bid].session_id, "old-claude");
      assert.equal(retained.transcripts[replacement], undefined);
      const calls = readFileSync(rexLog, "utf8").trimEnd().split("\n").map(l => JSON.parse(l));
      assert.equal(calls.filter(args => args.includes("session.swap_blocks")).length, 1);
      assert.ok(!calls.some(args => args[0] === "block" && args[1] === "close"));
      return;
    } else if (hosted) {
      const bin = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
      const daemon = spawn(process.execPath, [bin, "serve", "--daemon"], { env, stdio: ["ignore", "ignore", "pipe"] });
      const exited = once(daemon, "exit");
      let stderr = "";
      daemon.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
      const sock = join(dir, "serve.sock");
      const desktop = serveLink({ start: () => createConnection(sock), engine: "typescript", onState() {}, onEvent() {} });
      stopHost = async () => { desktop.stop(); daemon.kill("SIGTERM"); await exited; };
      const deadline = Date.now() + 8000;
      while (!existsSync(sock) && Date.now() < deadline) await delay(20);
      assert.ok(existsSync(sock), stderr);
      desktop.start();
      while (!desktop.ready("switch.harness") && Date.now() < deadline) await delay(20);
      assert.ok(desktop.ready("switch.harness"), stderr);
      const request = { effort: "fixture", target: bid, exact: true, agent };
      const check = await desktop.requestEngine("switch.check", request);
      assert.equal(check.agent, agent);
      await assert.rejects(() => promisify(execFile)(process.execPath,
        [bin, "-e", "fixture", "switch", "--agent", agent, "--", bid], { env }), /new harness exited before commit/);
      await assert.rejects(() => desktop.requestEngine("switch.harness", request), /new harness exited before commit/);
      const retained = JSON.parse(readFileSync(state, "utf8"));
      assert.equal(retained.transcripts[bid].session_id, "old-claude");
      assert.equal(retained.spawned[bid].dir, work);
      assert.equal(retained.generation?.[bid], undefined);
      assert.equal(rollbacks, 2);
      failTrial = false;
      const resumed = await desktop.requestEngine("switch.harness", request);
      assert.deepEqual(resumed, { block: bid, previousBlock: bid, session: "session:fixture", checkout: work });
    } else {
      const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { env });
      assert.equal(stdout.trim(), bid); // the same Rex block: supervised, swapped in place
    }
    const st = JSON.parse(readFileSync(state, "utf8"));
    const sp = st.spawned[bid];
    const expectedKind = agent.startsWith("claude") ? "claude" : agent;
    assert.deepEqual([sp.kind, sp.agent, sp.model, sp.model_source], [expectedKind, agent,
      expectedKind === "claude" ? "sonnet" : null, expectedKind === "claude" ? "profile" : "default"]);
    if (expectedKind === "claude") {
      assert.deepEqual(sp.skills, [{ ...record, delivery: "plugin", seen: null }]);
      const argv = started[0]!;
      const bundle = argv[argv.lastIndexOf("--plugin-dir") + 1]!;
      assert.equal(realpathSync(join(bundle, "skills/proof")), skill);
    } else {
      assert.deepEqual(sp.skills, [{ ...record, delivery: "native", seen: join(home, ".agents/skills/proof") }]);
    }
    assert.equal(st.transcripts[bid].previous[0].session_id, "old-claude");
    assert.match(st.generation[bid], /^[0-9a-f]{32}$/);
    let prompt: string;
    if (agent === "codex") {
      assert.equal(st.transcripts[bid].session_id, "thr-new");
      assert.deepEqual(started, [["env", "REX_EFFORT_GENERATION=" + st.generation[bid], "/bin/sh", "-c", "exec sleep 60", "stub", "thr-new"]]);
      // rex-effort's edit hooks go with the thread in the daemon; the resume line keeps the TUI a client of it.
      const params = daemonSeen.find((r) => r.method === "thread/start")!.params;
      assert.equal(params.cwd, work);
      assert.equal(params.config.bypass_hook_trust, undefined, "only rex-effort's own hooks are trusted");
      assert.ok(params.config.hooks.state["/<session-flags>/config.toml:pre_tool_use:0:0"].trusted_hash);
      assert.match(params.config.hooks.PreToolUse[0].hooks[0].command, /touched --check$/);
      assert.equal(params.config.hooks.PreToolUse[0].matcher, "^apply_patch$");
      prompt = daemonSeen.find((r) => r.method === "turn/start")!.params.input[0].text;
    } else {
      prompt = started[0]!.at(-1)!;
      assert.equal(started[0]!.at(-2), agent === "opencode" ? "--prompt" : "--");
    }
    if (expectedKind !== "claude") assert.ok(prompt.includes(join(skill, "SKILL.md")));
    if (orchestrator) {
      if (agent === "claude-lean") assert.match(prompt, /^Custom switch/);
      assert.match(prompt, /orchestrator of Rex session session:fixture/);
      assert.ok(prompt.includes(work));
      assert.ok(prompt.includes(join(dir, "handoff.md")));
      assert.match(prompt, /implementation, investigation, reviews and fixes/);
      assert.match(prompt, /recover or reassign/);
      assert.match(prompt, /Never merge a PR/);
      assert.match(readFileSync(join(dir, "handoff.md"), "utf8"), /rex-effort burst/);
    } else {
      assert.match(prompt, /Continue as agent block blk/);
      assert.doesNotMatch(prompt, /implementation, investigation, reviews and fixes/);
    }
    const calls = readFileSync(rexLog, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
    assert.ok(!calls.some((c) => ["window", "send-key"].includes(c[0]) || (c[0] === "block" && c[1] === "close")));
    const action = readFileSync(join(dir, "actions.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)).find((a) => a.action === "switch");
    assert.deepEqual([action.block, action.from, action.to], [bid, "claude", expectedKind]);
  } finally {
    await stopHost?.();
    for (const c of stubs) c.kill();
    for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

}

function listen(path: string, onPeer: (s: Socket) => void): Promise<Server> {
  const server = createServer(onPeer);
  return new Promise((resolve, reject) => server.once("error", reject).listen(path, () => resolve(server)));
}

test("a successor block takes over its predecessor's record, children, holds and log entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-move-"));
  try {
    const cfg = { name: "S", state: join(dir, "state.json") },
      old = "block:old",
      next = "block:new";
    updateState(cfg, (st) => {
      st.spawned[old] = { name: "worker", parent: "block:parent", kind: "claude" };
      st.spawned["block:kid"] = { parent: old };
      st.holds[old] = ["db"];
      st.pushed["DONE:" + old] = "x";
    });
    record(cfg, "send", { by: old, block: old, text: "hello" });
    updateState(cfg, (st) => move(st, old, next));
    const st = JSON.parse(readFileSync(cfg.state, "utf8"));
    assert.equal(st.spawned[next].parent, "block:parent");
    assert.equal(st.spawned["block:kid"].parent, next);
    assert.deepEqual(st.holds, { [next]: ["db"] });
    assert.deepEqual(st.pushed, { ["DONE:" + next]: "x" });
    assert.deepEqual(st.predecessors, { [next]: old });
    assert.deepEqual([actions(cfg)[0]!.by, actions(cfg)[0]!.block], [next, next]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
