import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { address, takeArgv } from "./supervisor.ts";

test("reopen resumes a burst whose block is gone in a new block, and its state and old ids follow it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-reopen-"));
  const sid = "session:fixture", old = "block:" + randomUUID(), next = "block:" + randomUUID();
  const config = join(dir, "effort.json"), state = join(dir, "state.json"), log = join(dir, "rex-calls"), fake = join(dir, "rex");
  // The new block's supervisor answers that its harness is running.
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(next, true), resolve));
  try {
    writeFileSync(config, JSON.stringify({
      session: "Fixture", state,
      burst: {
        agents: { fixture: { cmd: "fake-harness", kind: "opencode", continue: "--continue {conversation}" } },
        profiles: { fixture: { agent: "fixture", place: "dir" } },
        default: "fixture",
      },
    }));
    writeFileSync(state, JSON.stringify({
      spawned: { [old]: { name: "ABC-1", agent: "fixture", kind: "opencode", dir } },
      transcripts: { [old]: { session_id: "conv-1", transcript_path: null, kind: "opencode" } },
      holds: { [old]: ["port:8084"] },
    }));
    writeFileSync(fake, `#!${process.execPath}
      const args=process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
      let result={};
      if(args[0]==="session"&&args[1]==="list") result={sessions:[{label:"Fixture",session_id:${JSON.stringify(sid)}}]};
      else if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args[0]==="window") result={block_ids:[${JSON.stringify(next)}]};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      else if(args.includes("format")) result={content:""};
      console.log(JSON.stringify(result));`);
    chmodSync(fake, 0o700);
    const reopen = new URL("./reopen.ts", import.meta.url).href, core = new URL("./core.ts", import.meta.url).href;
    const env = { ...process.env, PATH: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
    const run = async (spec: string) => JSON.parse((await promisify(execFile)(process.execPath, ["--input-type=module", "-e",
      `import {reopen, agentBlock} from ${JSON.stringify(reopen)}; import {loadConfig, loadState} from ${JSON.stringify(core)};
       const cfg = loadConfig(${JSON.stringify(config)});
       console.log(JSON.stringify(${JSON.stringify(spec)} === "resolve" ? agentBlock(cfg, loadState(cfg), ${JSON.stringify(old.slice(-8))}) : await reopen(cfg, ${JSON.stringify(spec)})));`,
    ], { env })).stdout);
    assert.deepEqual(await run("ABC-1"), { effort: "effort", block: next, session: "Fixture", agent: old, reopened: true });
    const calls = readFileSync(log, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as string[]);
    const opened = calls.find((c) => c[0] === "window")!;
    assert.deepEqual(opened.slice(0, 8), ["window", "new", "ABC-1", "-s", sid, "-c", dir, "--focus=false"]);
    const command = opened.slice(opened.indexOf("--") + 1);
    assert.deepEqual(takeArgv(command[command.indexOf("--argv-file") + 1]!), ["fake-harness", "--continue", "conv-1"]);
    const st = JSON.parse(readFileSync(state, "utf8"));
    assert.equal(st.predecessors[next], old);
    assert.equal(st.spawned[next].name, "ABC-1");
    assert.deepEqual(st.holds[next], ["port:8084"]);
    assert.equal(st.transcripts[next].session_id, "conv-1");
    assert.equal(st.spawned[old] ?? st.transcripts[old], undefined);
    // Its first block, or the last characters of it, still names the agent: it resolves to the new block.
    assert.equal(await run("resolve"), next);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an agent's first block and its later ones all lead to its current block", async () => {
  const { successor } = await import("./core.ts");
  const { blockChain } = await import("../shared/blockChain.ts");
  // block:a was switched to block:b, which was then reopened as block:c.
  const st = { predecessors: { "block:b": "block:a", "block:c": "block:b" } };
  assert.deepEqual(blockChain(st, "block:a"), ["block:a", "block:b", "block:c"]);
  assert.deepEqual(blockChain(st, "block:c"), ["block:a", "block:b", "block:c"]);
  assert.equal(successor(st, "block:a"), "block:c");
  assert.equal(successor(st, "block:b"), "block:c");
  assert.equal(successor(st, "block:other"), "block:other");
});

test("the orchestrator's name picks the effort's current lead over an old orchestrator block", async () => {
  const { agentBlock } = await import("./reopen.ts");
  const cfg = { name: "e", orchestrator: "Orchestrator" };
  const st = {
    spawned: {}, archived: {}, predecessors: {},
    transcripts: { "block:old": { session_id: "a" }, "block:lead": { session_id: "b" } },
    project_lead: { session: "session:s", block: "block:lead" },
  };
  assert.equal(agentBlock(cfg, st, "Orchestrator"), "block:lead");
  assert.equal(agentBlock(cfg, { ...st, project_lead: undefined, archived: { "block:old": {} } }, "Orchestrator"), "block:lead");
  assert.throws(() => agentBlock(cfg, { ...st, project_lead: undefined }, "Orchestrator"), /2 agents match/);
});

test("a reopen that recreates the lost Rex session records the new session as the effort's (EFT-299)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-reopen-session-"));
  const old = "block:" + randomUUID(), next = "block:" + randomUUID();
  const estate = join(dir, "effort");
  const configDir = join(dir, "efforts");
  mkdirSync(estate);
  mkdirSync(configDir);
  const config = join(configDir, "effort.json"), state = join(estate, "state.json"), fake = join(dir, "rex");
  const handoff = join(estate, "handoff.md"), closed = "2026-12-17T07:00:00.000Z";
  const beforeClose = new Date("2026-12-17T06:59:59.000Z");
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(next, true), resolve));
  try {
    writeFileSync(config, JSON.stringify({
      session: "Fixture", session_id: "session:old", state,
      burst: {
        agents: { fixture: { cmd: "fake-harness", kind: "opencode", continue: "--continue {conversation}" } },
        profiles: { fixture: { agent: "fixture", place: "dir" } },
        default: "fixture",
      },
    }));
    utimesSync(config, beforeClose, beforeClose);
    writeFileSync(handoff, "# Saved before the reopen\n");
    utimesSync(handoff, beforeClose, beforeClose);
    writeFileSync(state, JSON.stringify({
      closed,
      spawned: { [old]: { name: "ABC-1", agent: "fixture", kind: "opencode", dir } },
      transcripts: { [old]: { session_id: "conv-1", transcript_path: null, kind: "opencode" } },
    }));
    // Rex lost session:old. session.create makes session:new, which later calls see.
    writeFileSync(fake, `#!${process.execPath}
      const fs=require("node:fs"), args=process.argv.slice(2), made=${JSON.stringify(join(dir, "made"))};
      let result={};
      if(args[0]==="session"&&args[1]==="list") result={sessions:fs.existsSync(made)?[{label:"Fixture",session_id:"session:new"}]:[]};
      else if(args.includes("session.create")) { fs.writeFileSync(made,""); result={session_id:"session:new",initial_windows:[{block_ids:[${JSON.stringify(next)}]}]}; }
      else if(args[0]==="do") result={blocks:[],view:{windows:[]}};
      else if(args.includes("process")) result={foreground:{name:"fake-harness"}};
      else if(args.includes("format")) result={content:""};
      console.log(JSON.stringify(result));`);
    chmodSync(fake, 0o700);
    const reopen = new URL("./reopen.ts", import.meta.url).href, core = new URL("./core.ts", import.meta.url).href;
    const snapshot = new URL("./handoffSnapshot.ts", import.meta.url).href;
    const env = { ...process.env, PATH: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
    const out = JSON.parse((await promisify(execFile)(process.execPath, ["--input-type=module", "-e",
      `import assert from "node:assert/strict"; import {handoffSnapshot} from ${JSON.stringify(snapshot)};
       import {reopen} from ${JSON.stringify(reopen)}; import {effortSession, loadConfig, loadState, sessions} from ${JSON.stringify(core)};
       assert.equal((await handoffSnapshot("effort", async () => [])).final, true);
       await reopen(loadConfig(${JSON.stringify(config)}), "ABC-1");
       assert.equal(loadState(loadConfig("effort")).closed, ${JSON.stringify(closed)}, "legacy reopen retains its prior close marker");
       await assert.rejects(handoffSnapshot("effort", async () => []), /closed/i);
       console.log(JSON.stringify(effortSession(loadConfig(${JSON.stringify(config)}), sessions()) ?? null));`,
    ], { env })).stdout);
    assert.deepEqual(out, { label: "Fixture", session_id: "session:new" });
    assert.equal(JSON.parse(readFileSync(config, "utf8")).session_id, "session:new");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
