import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { starter } from "./burst.ts";
import { loadState, type Bag } from "./core.ts";
import { ackKickoff, kickoffLine, kickoffPath, kickoffText, readKickoff, showKickoff, writeKickoff } from "./kickoff.ts";
import { takeArgv } from "./supervisor.ts";

const temp = () => mkdtempSync(join(tmpdir(), "rex-effort-kickoff-"));

test("--kickoff takes a file's contents or the text itself, never an empty kickoff", () => {
  const dir = temp();
  try {
    writeFileSync(join(dir, "k.md"), "# Goal\nShip it\n");
    assert.equal(kickoffText("k.md", dir), "# Goal\nShip it\n");
    assert.equal(kickoffText("Fix the login redirect", dir), "Fix the login redirect");
    assert.throws(() => kickoffText("  ", dir), /empty/);
    const long = "Goal: ship the login redirect fix.\n".repeat(60); // ~2,000 chars: too long for a file name
    assert.equal(kickoffText(long, dir), long);
    assert.equal(kickoffText("a\0b", dir), "a\0b");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a written kickoff records its source; the child prints it and acknowledges to that block once", async () => {
  const dir = temp();
  try {
    const cfg: Bag = { name: "child", session: "Child", _path: join(dir, "child.json"), state: join(dir, "child", "state.json") };
    assert.equal(readKickoff(cfg), null);
    assert.match(showKickoff(cfg), /no kickoff for Child/);
    const source = { host: "local", effort: "lead", session: "Lead", block: "block:lead-1", name: "Orchestrator" };
    const path = writeKickoff(cfg.state, "Goal: ship", source);
    assert.equal(path, kickoffPath(cfg.state));
    assert.equal(path, join(dir, "child", "briefs", "team-lead-kickoff.md"));
    assert.equal(readFileSync(path, "utf8"), "Goal: ship\n");
    assert.deepEqual(loadState(cfg).kickoff.source, source);
    const shown = showKickoff(cfg);
    assert.match(shown, /from: lead block:lead-1 \(Orchestrator\)/);
    assert.match(shown, /acknowledged: not yet/);
    assert.match(shown, /Goal: ship$/);

    const sent: [Bag, string][] = [];
    const out = await ackKickoff(cfg, "ship it; read the repo", starter.texts, async (src, msg) => {
      sent.push([src, msg]);
      return "sent to " + src.name;
    });
    assert.equal(out, "sent to Orchestrator");
    assert.deepEqual(sent, [[source, "Kickoff acknowledged by effort child (Rex session Child): ship it; read the repo"]]);
    assert.equal(loadState(cfg).kickoff.acked.text, "ship it; read the repo");
    assert.match(showKickoff(cfg), /acknowledged: 20/);
    assert.equal(JSON.parse(showKickoff(cfg, true)).source.block, "block:lead-1");
    await assert.rejects(ackKickoff(cfg, " ", starter.texts, async () => ""), /goal and your first action/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a kickoff file written by hand is read, but has no source to acknowledge to", async () => {
  const dir = temp();
  try {
    const cfg: Bag = { name: "c", session: "C", _path: join(dir, "c.json"), state: join(dir, "c", "state.json") };
    writeKickoff(cfg.state, "by hand", null);
    assert.match(showKickoff(cfg), /from: unknown/);
    await assert.rejects(ackKickoff(cfg, "x; y", starter.texts, async () => ""), /no recorded source block/);
    assert.match(kickoffLine(starter.texts, "/k.md", null, "C"), /^Your kickoff is at \/k\.md, from no source effort/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("new --kickoff writes the kickoff into the child's state before its orchestrator starts, and names it first", () => {
  const dir = temp();
  try {
    const log = join(dir, "calls"),
      fake = join(dir, "rex"),
      kickoffFile = join(dir, "state", "Kid", "briefs", "team-lead-kickoff.md");
    writeFileSync(
      fake,
      `#!${process.execPath}
      const fs=require("node:fs"), args=process.argv.slice(2);
      // What session.create sees: the kickoff is already there.
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify([...args, fs.existsSync(${JSON.stringify(kickoffFile)})])+"\\n");
      console.log(JSON.stringify(args[0]==="session" ? {sessions:[]} : args[2]==="session.create" ? {session_id:"session:kid",initial_windows:[{block_ids:["block:kid"]}]} : {}));`,
    );
    chmodSync(fake, 0o700);
    const program = `import {launchCommand} from ${JSON.stringify(new URL("./launch.ts", import.meta.url).href)};
      await launchCommand("new", {name:"Kid",repo:${JSON.stringify(dir)},agent:"claude",kickoff:"Goal: ship the thing"}, {});`;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state") },
    });
    const calls = readFileSync(log, "utf8").trim().split("\n").map((s) => JSON.parse(s));
    const create = calls.find((args) => args[2] === "session.create");
    assert.equal(create.at(-1), true, "the kickoff is written before the orchestrator's session is created");
    const command: string[] = JSON.parse(create[3]).initial_windows[0].layout.block.options.command;
    const i = command.indexOf("--argv-file");
    const prompt = (i < 0 ? command : takeArgv(command[i + 1]!)).at(-1)!;
    assert.match(prompt, new RegExp("Your kickoff is at " + kickoffFile.replace(/[.*+?^$()|[\]\\]/g, "\\$&")));
    assert.match(prompt, /kickoff --ack/);
    assert.equal(readFileSync(kickoffFile, "utf8"), "Goal: ship the thing\n");
    const st = JSON.parse(readFileSync(join(dir, "state", "Kid", "state.json"), "utf8"));
    assert.equal(st.kickoff.path, kickoffFile);
    assert.equal(st.kickoff.source, null, "run outside an effort, the kickoff has no source");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
