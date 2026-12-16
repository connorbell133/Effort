import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { starter } from "./burst.ts";
import { loadState, type Bag } from "./core.ts";
import { ackKickoff, kickoffLine, kickoffPath, kickoffText, readKickoff, showKickoff, writeKickoff } from "./kickoff.ts";
import { takeArgv } from "./supervisor.ts";
import { storedProblems } from "../shared/settingsSchema.ts";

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
    assert.equal(kickoffText("a \0b", dir), "a \0b");
    // One word is a file name: a mistyped path, a folder or a bare word is refused, never the kickoff.
    assert.throws(() => kickoffText("briefs/kickof.md", dir), /--kickoff: no file .*briefs\/kickof\.md/);
    assert.throws(() => kickoffText("kickof.txt", dir), /no file/);
    for (const word of ["kickof", "KICKOF.MD", "notes.markdown", ".", "a\0b"])
      assert.throws(() => kickoffText(word, dir), /no file/, word);
    assert.equal(kickoffText("Fix docs/reference.md", dir), "Fix docs/reference.md");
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

/** A fake `rex` on PATH in `dir`: logs its arguments to dir/calls, then runs `body` (args is its argv). */
function fakeRex(dir: string, body: string) {
  writeFileSync(
    join(dir, "rex"),
    `#!${process.execPath}
    const fs=require("node:fs"), args=process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(join(dir, "calls"))},JSON.stringify(args)+"\\n");
    ${body}`,
  );
  chmodSync(join(dir, "rex"), 0o700);
}
const launch = new URL("./launch.ts", import.meta.url).href;
const runIn = (dir: string, program: string, env: Bag = {}) =>
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state"), ...env },
    encoding: "utf8",
    stdio: "pipe",
  });

test("a failed launch removes the state folder new --kickoff made, never one that was there before", () => {
  const dir = temp();
  try {
    fakeRex(dir, `if (args[2]==="session.create") process.exit(1); console.log(JSON.stringify({sessions:[]}));`);
    const kept = join(dir, "state", "Old", "notes.md");
    mkdirSync(join(dir, "state", "Old"), { recursive: true });
    writeFileSync(kept, "keep me");
    for (const name of ["Fresh", "Old"])
      assert.throws(
        () => runIn(dir, `import {launchCommand} from ${JSON.stringify(launch)};
          await launchCommand("new", {name:${JSON.stringify(name)},repo:${JSON.stringify(dir)},agent:"claude",kickoff:"Goal: ship"}, {});`),
        /rex: exit 1/,
      );
    assert.equal(existsSync(join(dir, "state", "Fresh")), false, "the folder new made is gone");
    assert.equal(readFileSync(kept, "utf8"), "keep me", "a folder that was there before is kept");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("new --kickoff in an effort's block records that block as the source, and kickoff --ack is typed into it", () => {
  const dir = temp();
  try {
    fakeRex(
      dir,
      `const lead={block:{block_id:"block:lead-1",label:"Orchestrator",creator_name:"com.superlogical.terminal"}};
      const kid={block:{block_id:"block:kid",label:"Orchestrator",creator_name:"com.superlogical.terminal"}};
      const made=fs.readFileSync(${JSON.stringify(join(dir, "calls"))},"utf8").includes("session.create");
      const all=[{session_id:"session:lead",label:"Lead"}].concat(made?[{session_id:"session:kid",label:"Kid"}]:[]);
      const sid=args.includes("-s") ? args[args.indexOf("-s")+1] : "";
      const asked=args[0]==="do" && !sid ? JSON.parse(args.at(-1)) : {};
      console.log(JSON.stringify(
        args[0]==="session" ? {sessions:all}
        : args[2]==="session.create" ? {session_id:"session:kid",initial_windows:[{block_ids:["block:kid"]}]}
        : args[0]==="do" && sid ? {blocks:[sid==="session:kid"?kid:lead]}
        : args[0]==="do" ? {sid:(all.find(s=>s.label===asked.name||s.session_id===asked.name)||{session_id:asked.session}).session_id, here:asked.session}
        : {}));`,
    );
    mkdirSync(join(dir, "efforts"));
    writeFileSync(join(dir, "efforts", "lead.json"), JSON.stringify({ session: "Lead" }));
    const env = { REX_SESSION: "session:lead", REX_BLOCK: "block:lead-1" };
    runIn(dir, `import {launchCommand} from ${JSON.stringify(launch)};
      await launchCommand("new", {name:"Kid",repo:${JSON.stringify(dir)},agent:"claude",kickoff:"Goal: ship"}, {});`, env);
    const st = JSON.parse(readFileSync(join(dir, "state", "Kid", "state.json"), "utf8"));
    assert.deepEqual(st.kickoff.source, { host: "local", effort: "lead", session: "Lead", block: "block:lead-1", name: "Orchestrator" });
    assert.equal(JSON.parse(readFileSync(join(dir, "efforts", "Kid.json"), "utf8")).session_id, "session:kid",
      "new records the id of the session it made (EFT-299)");
    assert.deepEqual(storedProblems("effort", JSON.parse(readFileSync(join(dir, "efforts", "Kid.json"), "utf8"))), {},
      "every key new writes is one the settings know (EFT-345)");

    const out = runIn(
      dir,
      `import {ackKickoff} from ${JSON.stringify(new URL("./kickoff.ts", import.meta.url).href)};
      import {loadConfig} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
      import {starter} from ${JSON.stringify(new URL("./burst.ts", import.meta.url).href)};
      console.log(await ackKickoff(loadConfig("Kid"), "ship; read the repo", starter.texts));`,
      { REX_SESSION: "session:kid", REX_BLOCK: "block:kid" },
    );
    assert.match(out, /Orchestrator/);
    const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((s) => JSON.parse(s));
    const typed = calls.find((args) => args[0] === "send" && args[2] === "block:lead-1");
    assert.match(typed?.at(-1) ?? "", /^Kickoff acknowledged by effort Kid \(Rex session Kid\): ship; read the repo$/);
    assert.equal(JSON.parse(readFileSync(join(dir, "state", "Kid", "state.json"), "utf8")).kickoff.acked.text, "ship; read the repo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
