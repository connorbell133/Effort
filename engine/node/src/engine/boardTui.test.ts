import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { resolveBoardCli } from "./boardCli.ts";

test("opening a managed Board finds the desktop launcher and its independent sibling without PATH", t => {
  const resources = mkdtempSync("/tmp/effort-board-launch-");
  t.after(() => rmSync(resources, { recursive: true, force: true }));
  const engine = join(resources, "engine", "node");
  const stable = join(resources, "bin", "rex-effort");
  const sibling = join(resources, "cli", "bin", "rex-effort");
  mkdirSync(join(resources, "bin"), { recursive: true });
  mkdirSync(join(resources, "cli", "bin"), { recursive: true });
  assert.equal(resolveBoardCli(engine, ""), undefined);
  writeFileSync(sibling, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  assert.equal(resolveBoardCli(engine, ""), sibling);
  writeFileSync(stable, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  assert.equal(resolveBoardCli(engine, ""), stable);
});

function fakeRex(dir: string) {
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + String.raw`
const fs = require("node:fs"), args = process.argv.slice(2), dir = process.env.HOME;
const record = (name, pid) => fs.appendFileSync(dir + "/" + name, pid + "\n");
const send = value => console.log(JSON.stringify(value));
const sessions = [{session_id:"session:1",label:"Fixture"}];
const worker = { block: { block_id: "block:worker", creator_name: "com.superlogical.terminal", label: "Workers/Review worker" },
  status: { records: [{ app: "claude", state: "working", msg: "Compare snapshots" }] } };
const snap = p => p.name ? {sid:"session:1"} : {view:{windows:[]},blocks:[worker]};
if (args.includes("--all")) {
  record("links", process.pid);
  record("hosts", process.ppid);
  const {fifo} = JSON.parse(args.at(-1));
  require("node:readline").createInterface({input:fs.createReadStream(fifo)}).on("line", line => {
    const q = JSON.parse(line);
    send({id:q.id,result:q.method==="session.list" ? {sessions} : q.op==="snap" ? snap(q.args) : {}});
  });
} else if (args.some(s => s.endsWith("watch.lua"))) {
  record("watchers", process.pid);
  setInterval(() => {}, 60000);
} else if (args.includes("--args")) send(snap(JSON.parse(args.at(-1))));
else if (args.includes("list")) send({sessions});
else send({});
`, { mode: 0o700 });
}

for (const mode of ["external", "direct"]) {
  test("terminal Board automation in " + mode + " mode", { timeout: 60000 }, async (t) => {
    const dir = mkdtempSync("/tmp/effort-tui-");
    const env = {
      HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_HOME: dir, PATH: dir + ":/usr/bin:/bin:/usr/sbin:/sbin",
      REX_EFFORT_DIRECT_ENGINE: mode === "direct" ? "1" : "0",
    };
    mkdirSync(join(dir, "efforts"));
    const external = mode === "external";
    const path = join(dir, external ? "fixture.json" : "efforts/fixture.json");
    const registered = join(dir, "efforts/fixture.json");
    writeFileSync(path, JSON.stringify({ session: "Fixture", interval: 1, auto_detach: false }));
    if (external) writeFileSync(registered, JSON.stringify({ session: "Other session", fixture_setting: false }));
    fakeRex(dir);
    const entry = new URL("./engineMain.ts", import.meta.url).href;
    writeFileSync(join(dir, "client.mjs"), `import {engineMain} from ${JSON.stringify(entry)};await engineMain(["tui","--effort",${JSON.stringify(external ? path : "fixture")}]);\n`);
    const launch = join(dir, "board.sh");
    writeFileSync(
      launch,
      '#!/bin/sh\nstty cols 140 rows 36\nexec "' + process.execPath.replaceAll('"', '\\"') + '" "$HOME/client.mjs"\n',
      { mode: 0o700 },
    );
    // BSD script requires a controlling terminal itself. macOS ships Expect, whose spawn allocates one from a pipe.
    const mac = process.platform === "darwin";
    const argv = mac
      ? [
          "-c",
          [
            "set timeout -1",
            "spawn -noecho $env(HOME)/board.sh",
            "fconfigure stdin -blocking 0 -translation binary -buffering none",
            "fileevent stdin readable {if {[eof stdin]} {fileevent stdin readable {}} else {send -raw -- [read stdin]}}",
            "expect eof",
            "exit [lindex [wait] 3]",
          ].join("\n"),
        ]
      : ["-q", "-e", "-c", launch, "/dev/null"];
    const p = spawn(mac ? "expect" : "script", argv, { env, cwd: dir });
    const exited = once(p, "exit");
    let out = "";
    p.stdout.on("data", b => { out += b.toString(); });
    p.stderr.on("data", b => { out += b.toString(); });
    const ids = (name: string) => {
      const file = join(dir, name);
      return existsSync(file) ? readFileSync(file, "utf8").trim().split(/\s+/).map(Number).filter(n => n > 1) : [];
    };
    const owner = () => {
      const file = join(dir, "fixture/engine.lock");
      return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    };
    async function until(check: () => boolean) {
      for (let i = 0; i < 400; i++) {
        if (check()) return;
        await delay(25);
      }
      assert.fail(out.slice(-1000));
    }
    t.after(async () => {
      if (p.exitCode === null && p.signalCode === null) p.kill();
      await exited;
      const daemon = ids("hosts").at(-1);
      if (daemon && existsSync(join(dir, "serve.sock"))) {
        process.kill(daemon, "SIGTERM");
        await until(() => !existsSync(join(dir, "serve.sock")));
      }
      rmSync(dir, { recursive: true, force: true });
    });
    const quit = async () => {
      p.stdin.write("q");
      await until(() => out.includes("Press q again"));
      p.stdin.write("q");
      assert.equal((await exited)[0], 0, out.slice(-800));
    };
    await until(() => out.includes("engine board"));
    assert.match(owner(), /^board \d+$/);
    p.stdin.write("c");
    await until(() => out.includes("Config ›"));
    p.stdin.write("fixture_setting true\r");
    await until(() => JSON.parse(readFileSync(path, "utf8")).fixture_setting === true);
    if (external) assert.equal(JSON.parse(readFileSync(registered, "utf8")).fixture_setting, false);
    await quit();
    assert.equal(existsSync(join(dir, "serve.start.lock")), false);
    assert.deepEqual(ids("hosts"), []);
  });
}
