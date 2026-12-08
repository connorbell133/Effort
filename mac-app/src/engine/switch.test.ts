import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { unframe } from "../main/harness/appserver.ts";
import type { Bag } from "./core.ts";
import { address } from "./supervisor.ts";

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
    const program = `import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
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

test("after the same folder is linked where Codex looks, the switch commits in place with the skill delivered natively", async () => {
  // A short root: a Unix socket path is limited to about 104 bytes.
  const dir = realpathSync(mkdtempSync("/tmp/rxsw-")),
    home = join(dir, "h"),
    work = join(dir, "work"),
    skill = join(home, ".claude/skills/proof"),
    bid = "block:" + randomUUID(),
    config = join(dir, "effort.json"),
    state = join(dir, "state.json"),
    rexLog = join(dir, "rex-calls");
  const daemonSeen: { method: string; params: Bag }[] = [],
    started: string[][] = [],
    stubs: ChildProcess[] = [];
  const servers: Server[] = [];
  try {
    mkdirSync(skill, { recursive: true });
    mkdirSync(work);
    writeFileSync(join(skill, "SKILL.md"), "---\nname: proof\ndescription: prove it\n---\n");
    mkdirSync(join(home, ".agents/skills"), { recursive: true });
    symlinkSync(skill, join(home, ".agents/skills/proof")); // the user's explicit, shared install
    const codex = { cmd: "codex", kind: "codex", thread: { approvalPolicy: "never" }, resume: "/bin/sh -c 'exec sleep 60' stub {thread}" };
    writeFileSync(config, JSON.stringify({ session: "session:fixture", state, burst: { agents: { codex } } }));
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
      await listen(address(bid, true), (peer) => {
        let buf = "",
          decision: string[] = [];
        peer.on("data", (d) => {
          buf += d;
          for (let i; (i = buf.indexOf("\n")) >= 0; ) {
            const m = JSON.parse(buf.slice(0, i));
            buf = buf.slice(i + 1);
            const reply = (o: Bag) => peer.write(JSON.stringify(o) + "\n");
            if (m === "status") reply({ running: true });
            else if (m === "prepare") reply({ prepared: !!trial && trial.exitCode === null });
            else if (m === "commit") {
              const st = JSON.parse(readFileSync(decision[0]!, "utf8"));
              reply({ committed: st.generation?.[bid] === decision[1] });
            } else if (m === "rollback") reply({ committed: false });
            else if (m.argv) {
              started.push(m.argv);
              decision = m.decision;
              trial = spawn(m.argv[0], m.argv.slice(1), { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } });
              stubs.push(trial);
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
      require("node:fs").appendFileSync(${JSON.stringify(rexLog)},JSON.stringify(args)+"\\n");
      const block={block:{block_id:${JSON.stringify(bid)},creator_name:"com.superlogical.terminal",label:"bursts/blk",placement:"detached"},
        status:{records:[{app:"claude",state:"idle"}]},process:{foreground:{name:"claude",cwd:${JSON.stringify(work)}}}};
      let out={};
      if(args[0]==="do") out={blocks:[block],view:{windows:[]}};
      else if(args.includes("process")) out={foreground:{name:"sh"}};
      else if(args.includes("format")) out={content:""};
      else if(args.includes("program_status")) out={records:[{app:"codex",state:"idle"}]};
      console.log(JSON.stringify(out));`,
    );
    chmodSync(fake, 0o700);
    const program = `import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
      await launchCommand("switch",{name:"blk",agent:"codex"},loadConfig(${JSON.stringify(config)}),true);`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], {
      env: { PATH: dir, HOME: home, REX_EFFORT_HOME: join(home, ".rex-effort"), REX_EFFORT_STATE: dir },
    });

    assert.equal(stdout.trim(), bid); // the same Rex block: supervised, swapped in place
    const st = JSON.parse(readFileSync(state, "utf8"));
    const sp = st.spawned[bid];
    assert.deepEqual([sp.kind, sp.agent, sp.model, sp.model_source], ["codex", "codex", null, "default"]);
    assert.deepEqual(sp.skills, [{ ...record, delivery: "native", seen: join(home, ".agents/skills/proof") }]);
    assert.equal(st.transcripts[bid].session_id, "thr-new");
    assert.equal(st.transcripts[bid].previous[0].session_id, "old-claude"); // the Claude transcript is kept
    assert.match(st.generation[bid], /^[0-9a-f]{32}$/);
    assert.deepEqual(started, [["env", "REX_EFFORT_GENERATION=" + st.generation[bid], "/bin/sh", "-c", "exec sleep 60", "stub", "thr-new"]]);
    const start = daemonSeen.find((r) => r.method === "thread/start")!;
    assert.equal(start.params.cwd, work);
    const turn = daemonSeen.find((r) => r.method === "turn/start")!;
    assert.match(turn.params.input[0].text, new RegExp(join(skill, "SKILL.md").replaceAll("/", "\\/")));
    const calls = readFileSync(rexLog, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
    assert.ok(!calls.some((c) => ["window", "send-key"].includes(c[0]) || (c[0] === "block" && c[1] === "close")));
    const action = readFileSync(join(dir, "actions.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)).find((a) => a.action === "switch");
    assert.deepEqual([action.block, action.from, action.to], [bid, "claude", "codex"]);
  } finally {
    for (const c of stubs) c.kill();
    for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

function listen(path: string, onPeer: (s: Socket) => void): Promise<Server> {
  const server = createServer(onPeer);
  return new Promise((resolve, reject) => server.once("error", reject).listen(path, () => resolve(server)));
}
