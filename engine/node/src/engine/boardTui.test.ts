import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { boardCliInvocation } from "./boardTui.ts";
import { effortHome } from "./core.ts";

test("engine-only Board actions pass a registered name to the independent CLI", t => {
  const dir = mkdtempSync("/tmp/effort-board-cli-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundled = join(dir, "rex-effort");
  const external = join(dir, "external effort.json");
  const registered = join(effortHome, "efforts", "Fixture.json");
  const cfg = { name: "Fixture", session: "Fixture session", _path: registered };
  const args = ["burst", "A task with spaces"];
  assert.deepEqual(boardCliInvocation(cfg, args, bundled, ""), ["rex-effort", ["-e", "Fixture", ...args]]);
  assert.deepEqual(boardCliInvocation({ ...cfg, _path: external }, args, bundled, ""), ["rex-effort", ["-e", external, ...args]]);
  assert.deepEqual(boardCliInvocation({ ...cfg, _path: undefined }, args, bundled, ""), ["rex-effort", ["-e", cfg.session, ...args]]);

  writeFileSync(bundled, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  assert.deepEqual(boardCliInvocation(cfg, args, bundled, ""), [process.execPath, [bundled, "-e", registered, ...args]]);
  assert.deepEqual(boardCliInvocation({ ...cfg, _path: external }, args, bundled, ""), [process.execPath, [bundled, "-e", external, ...args]]);
});

test("an engine-only Board uses the desktop's sibling CLI even when it is absent from PATH", t => {
  const resources = mkdtempSync("/tmp/effort-board-resources-");
  t.after(() => rmSync(resources, { recursive: true, force: true }));
  const bundled = join(resources, "engine", "node", "bin", "rex-effort");
  const sibling = join(resources, "cli", "bin", "rex-effort");
  mkdirSync(join(resources, "engine", "node", "bin"), { recursive: true });
  mkdirSync(join(resources, "cli", "bin"), { recursive: true });
  writeFileSync(join(resources, "cli", "cli-artifact.json"), "{}");
  writeFileSync(sibling, "#!" + process.execPath + "\nconsole.log(JSON.stringify(process.argv.slice(2)));\n", { mode: 0o700 });
  const cfg = { name: "Fixture", session: "Fixture label", _path: join(effortHome, "efforts", "Fixture.json") };
  const args = ["burst", "A task with spaces"];
  const [entry, argv] = boardCliInvocation(cfg, args, bundled, "");
  assert.deepEqual([entry, argv], [process.execPath, [sibling, "-e", "Fixture", ...args]]);
  assert.deepEqual(JSON.parse(execFileSync(entry, argv, { encoding: "utf8", env: { ...process.env, PATH: "" } })), ["-e", "Fixture", ...args]);

  symlinkSync(sibling, bundled);
  assert.deepEqual(boardCliInvocation(cfg, args, bundled, ""), [process.execPath, [bundled, "-e", "Fixture", ...args]]);
  const external = join(resources, "external effort.json");
  assert.deepEqual(boardCliInvocation({ ...cfg, _path: external }, args, bundled, ""), [process.execPath, [bundled, "-e", external, ...args]]);
});

function fakeRex(dir: string) {
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + String.raw`
const fs = require("node:fs"), args = process.argv.slice(2), dir = process.env.HOME;
const record = (name, pid) => fs.appendFileSync(dir + "/" + name, pid + "\n");
const send = value => console.log(JSON.stringify(value));
const sessions = [{session_id:"session:1",label:"Fixture"}];
const snap = p => p.name ? {sid:"session:1"} : {view:{windows:[]},blocks:[]};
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

for (const mode of ["registered", "external", "direct"]) {
  test("terminal Board automation in " + mode + " mode", { timeout: 60000 }, async (t) => {
    const dir = mkdtempSync("/tmp/effort-tui-");
    const env = {
      HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_HOME: dir, PATH: dir + ":/usr/bin:/bin:/usr/sbin:/sbin",
      REX_EFFORT_DIRECT_ENGINE: mode === "direct" ? "1" : "0",
    };
    mkdirSync(join(dir, "efforts"));
    const external = mode === "external";
    const path = join(dir, external ? "fixture.json" : "efforts/fixture.json");
    writeFileSync(path, JSON.stringify({ session: "Fixture", interval: 1, auto_detach: false }));
    fakeRex(dir);
    const entry = new URL("./cli.ts", import.meta.url).href;
    writeFileSync(join(dir, "client.mjs"), `import {main} from ${JSON.stringify(entry)};await main(["-e",${JSON.stringify(external ? path : "fixture")},"tui"]);\n`);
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
    if (mode !== "registered") {
      await until(() => out.includes("engine board"));
      assert.match(owner(), /^board \d+$/);
      await quit();
      assert.equal(existsSync(join(dir, "serve.start.lock")), false);
      assert.deepEqual(ids("hosts"), []);
      return;
    }
    await until(() => ids("hosts").length === 1 && out.includes("engine serve"));
    const first = ids("hosts")[0]!;
    assert.equal(owner(), "serve " + first);
    await until(() => ids("watchers").length === 1);
    process.kill(ids("watchers")[0]!);
    await until(() => ids("watchers").length > 1);
    assert.deepEqual(ids("hosts"), [first]);
    const offset = out.length;
    process.kill(ids("links")[0]!);
    await until(() => out.slice(offset).includes("engine disconnected"));
    await until(() => ids("hosts").length > 1 && out.slice(offset).includes("engine serve"));
    assert.deepEqual(ids("hosts"), [first, first], "only the Rex link restarted");
    process.kill(first, "SIGTERM");
    await until(() => ids("hosts").length > 2);
    const next = ids("hosts")[2]!;
    assert.notEqual(next, first);
    await until(() => owner() === "serve " + next);
    await quit();
    assert.doesNotMatch(out, /engine board/);
    assert.deepEqual(ids("hosts"), [first, first, next]);
    assert.equal(owner(), "serve " + next);
    process.kill(next, 0);
  });
}
