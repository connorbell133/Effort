// EFT-343: names that differ only in case, spaces or punctuation are one effort (one config file on a Mac disk, one
// state folder, one branch), so a second is refused before anything starts; and a session made for an effort whose
// config then can't be written is closed, not left running.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { effortKey } from "../shared/effort.ts";

const launch = new URL("./launch.ts", import.meta.url).href;

/** A fake `rex` on PATH in `dir` that logs its arguments to dir/calls, then runs `body` (args is its argv). */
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
const calls = (dir: string) =>
  existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((s) => JSON.parse(s) as string[]) : [];
function newEffort(dir: string, name: string) {
  const program = `import {launchCommand} from ${JSON.stringify(launch)};
    await launchCommand("new", {name:${JSON.stringify(name)},repo:${JSON.stringify(join(dir, "repo"))},agent:"claude"}, {});`;
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "state") },
      encoding: "utf8",
      stdio: "pipe",
    });
    return "";
  } catch (e) {
    return String((e as { stderr?: string }).stderr);
  }
}
const created = `console.log(JSON.stringify(args[0]==="session" ? {sessions:[]} : args[2]==="session.create" ? {session_id:"session:new",initial_windows:[{block_ids:["block:new"]}]} : {}));`;

test("effortKey: case, spaces and punctuation don't make another effort", () => {
  for (const name of ["qa-s3-a", "QA-S3-A", "qa-s3 a", "Qa_S3.A", "qa-s3-a."]) assert.equal(effortKey(name), "qa-s3-a", name);
  assert.notEqual(effortKey("qa-s3-b"), effortKey("qa-s3-a"));
});

test("a new effort named like an existing one but for case, spaces or punctuation is refused before Rex is asked", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-names-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "repo"));
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "qa-s3-a.json"), JSON.stringify({ session: "qa-s3-a", orchestrator: "Orchestrator" }));
  fakeRex(dir, created);
  for (const name of ["QA-S3-A", "qa-s3 a", "qa-s3-a"]) {
    const err = newEffort(dir, name);
    assert.match(err, /an effort named qa-s3-a exists/, name);
    if (name !== "qa-s3-a") assert.match(err, new RegExp(`\\(${name} differs from it only in case, spaces or punctuation`), name);
    assert.equal(calls(dir).some((c) => c[2] === "session.create"), false, name + ": no session was made");
  }
  assert.deepEqual(readdirSync(join(dir, "efforts")), ["qa-s3-a.json"]);
});

test("a session made for a new effort whose config can't be written is killed, not left with a running orchestrator", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-names-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "repo"));
  // Another writer takes the config file while Rex makes the session, as a name taken on a Mac disk did.
  fakeRex(dir, `if (args[2]==="session.create") { fs.mkdirSync(${JSON.stringify(join(dir, "efforts"))},{recursive:true}); fs.writeFileSync(${JSON.stringify(join(dir, "efforts", "Kid.json"))}, "{}"); }
    ${created}`);
  assert.match(newEffort(dir, "Kid"), /EEXIST/);
  const made = calls(dir);
  assert.ok(made.some((c) => c[2] === "session.create"));
  assert.ok(made.some((c) => c.join(" ") === "session kill session:new"), JSON.stringify(made));
  assert.equal(existsSync(join(dir, "state", "Kid")), false, "the state it made is gone");
});
