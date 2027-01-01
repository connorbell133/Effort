import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  bindable,
  bootstrapCheckout,
  bootstrapLine,
  bootstrapNewWorktree,
  candidates,
  claim,
  conflicts,
  exactBlock,
  HeldError,
  holdTarget,
  releaseTarget,
  safePattern,
  withGitWorktreeAdd,
} from "./checkoutRuntime.ts";
import { root, run } from "./core.ts";

const blocks = [
  { id: "block-aaaaaaaa", name: "web", ports: [5173] },
  { id: "block-bbbbbbbb", name: "api", ports: [] },
];

test("checkout claims protect the canonical destination across processes and cancel only their own lock", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-checkout-claim-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = join(dir, "branch", "real");
  const alias = join(dir, "alias");
  mkdirSync(real, { recursive: true });
  symlinkSync(real, alias);
  const first = join(real, "first");
  const second = join(real, "second");
  const dangling = join(alias, "pending");
  symlinkSync("../real/first", dangling);
  const source = new URL("./checkoutRuntime.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { claimCheckout } from ${JSON.stringify(source)};
    const release = await claimCheckout(${JSON.stringify(dangling)});
    process.once("SIGTERM", () => { release(); process.exit(0); });
    console.log("claimed");
    setInterval(() => {}, 1_000);
  `], { env: { ...process.env, REX_EFFORT_STATE: dir }, stdio: ["ignore", "pipe", "inherit"] });
  const stopped = new Promise<void>((resolve) => child.once("close", () => resolve()));
  t.after(async () => { child.kill(); await stopped; });
  const ready = await Promise.race([
    new Promise<string>((resolve) => child.stdout.once("data", (data) => resolve(String(data)))),
    stopped.then(() => "exited"),
  ]);
  assert.match(ready, /claimed/);
  const probe = `
    import assert from "node:assert/strict";
    import { claimCheckout } from ${JSON.stringify(source)};
    const alias = ${JSON.stringify(join(alias, "first"))};
    const second = ${JSON.stringify(second)};
  `;
  const check = (program: string) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe + program], {
    env: { ...process.env, REX_EFFORT_STATE: dir }, timeout: 5000,
  });
  // The holder reached the future worktree through a dangling relative link under a symlinked parent.
  await check(`await assert.rejects(claimCheckout(alias), /Another launch/);`);
  mkdirSync(first);
  await check(`
    await assert.rejects(claimCheckout(alias), /Another launch/);
    const free = await claimCheckout(second);
    free();
    await assert.rejects(claimCheckout(alias), /Another launch/);
  `);
  child.kill();
  await stopped;
  await check("const release = await claimCheckout(alias); release();");
});

test("hold names its block only by an exact name or id; otherwise the caller holds every word", () => {
  assert.equal(exactBlock(blocks, "web")?.id, "block-aaaaaaaa");
  assert.equal(exactBlock(blocks, "bbbbbb")?.name, "api");
  assert.equal(exactBlock(blocks, "we"), null, "never a partial name");
  assert.deepEqual(holdTarget(blocks, ["web", "db:x"], "me"), { spec: "web", items: ["db:x"] });
  assert.deepEqual(holdTarget(blocks, ["db:x"], "me"), { spec: "me", items: ["db:x"] });
  assert.deepEqual(holdTarget(blocks, ["web"], "me"), { spec: "me", items: ["web"] }, "one word is an item");
  assert.deepEqual(holdTarget(blocks, ["web", "db:x"], "me", "api"), { spec: "api", items: ["web", "db:x"] });
  assert.throws(() => holdTarget(blocks, ["db:x"], undefined), /REX_BLOCK/);
});

test("a first word that is only part of a block's name is refused, never held or released by the caller", () => {
  const named = [...blocks, { id: "block-cccccccc", name: "sample-task", ports: [] }];
  assert.throws(() => holdTarget(named, ["sample", "db:x"], "me"), /part of block sample-task's name.*--for/);
  assert.deepEqual(holdTarget(named, ["sample"], "me"), { spec: "me", items: ["sample"] }, "one word is an item");
  assert.deepEqual(holdTarget(named, ["sample", "db:x"], "me", "sample-task"), { spec: "sample-task", items: ["sample", "db:x"] });
  assert.deepEqual(releaseTarget(named, ["sample-task"], "me"), { spec: "sample-task", items: [] });
  assert.deepEqual(releaseTarget(named, ["web", "db:x"], "me"), { spec: "web", items: ["db:x"] });
  assert.deepEqual(releaseTarget(named, ["db:x"], "me"), { spec: "me", items: ["db:x"] });
  assert.throws(() => releaseTarget(named, ["sample"], "me"), /part of block sample-task's name/);
  assert.throws(() => releaseTarget(named, [], undefined), /REX_BLOCK/);
});

test("holds are exclusive among live blocks, all or none, and a port someone listens on counts as held", () => {
  const holds: Record<string, string[]> = { "block-bbbbbbbb": ["db:x"], "gone-block": ["db:y"] };
  assert.deepEqual(conflicts(blocks, holds, "block-aaaaaaaa", ["db:x", "db:y", "port:5173"]), ["db:x (held by api)"]);
  assert.deepEqual(conflicts(blocks, holds, "block-bbbbbbbb", ["port:5173"]), ["port:5173 (held by web)"]);
  assert.deepEqual(conflicts(blocks, holds, "block-bbbbbbbb", ["db:x"]), [], "a block's own hold is no conflict");
  assert.throws(() => claim(holds, blocks, "block-aaaaaaaa", ["db:z", "db:x"]), HeldError);
  assert.equal(holds["block-aaaaaaaa"], undefined, "nothing claimed when one item is taken");
  assert.deepEqual(claim(holds, blocks, "block-aaaaaaaa", ["db:y", "db:y"]), ["db:y"], "a gone block holds nothing");
});

test("port candidates skip listened, held and elsewhere-leased ports, and the range is checked", () => {
  const holds = { "block-bbbbbbbb": ["port:5172"] };
  assert.deepEqual(candidates([5170, 5175], blocks, holds, new Set([5174])), [5170, 5171, 5175]);
  assert.throws(() => candidates([10, 5], blocks, {}, new Set()), /port_range/);
  assert.throws(() => candidates([0, 5], blocks, {}, new Set()), /port_range/);
});

test("a port something listens on is not bindable, on any loopback or wildcard address", async () => {
  // localhost is ::1 on modern Node (Vite's default); a host without IPv6 has no ::1 to listen on.
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) {
    const server = createServer();
    const listening = await new Promise<boolean>((done) =>
      server.once("error", () => done(false)).listen({ port: 0, host }, () => done(true)),
    );
    if (!listening) continue;
    const port = (server.address() as { port: number }).port;
    try {
      assert.equal(await bindable(port), false, "a server on " + host);
    } finally {
      await new Promise((done) => server.close(done));
    }
    assert.equal(await bindable(port), true);
  }
});

test("bootstrap copies the missing ignored files, keeps existing ones, runs setup and reports it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-bootstrap-"));
  try {
    const source = join(dir, "main"),
      dest = join(dir, "new");
    mkdirSync(join(source, "apps/web"), { recursive: true });
    mkdirSync(join(source, "node_modules/x"), { recursive: true });
    mkdirSync(dest);
    writeFileSync(join(source, ".env"), "SECRET=1\n");
    writeFileSync(join(source, ".env.local"), "LOCAL=1\n");
    writeFileSync(join(source, "apps/web/.env"), "WEB=1\n");
    writeFileSync(join(source, "node_modules/x/.env"), "NO=1\n");
    writeFileSync(join(dest, ".env.local"), "MINE=1\n");
    assert.equal(await bootstrapCheckout(source, dest, null), null);
    assert.equal(await bootstrapCheckout(source, dest, { copy: [] }), null);
    const r = (await bootstrapCheckout(source, dest, { copy: [".env*", "**/.env", "../outside"], setup: "test -f .env && echo ready > setup.out" }))!;
    assert.deepEqual(r.copied, [".env", "apps/web/.env"]);
    assert.equal(readFileSync(join(dest, ".env.local"), "utf8"), "MINE=1\n", "an existing file is kept");
    assert.equal(existsSync(join(dest, "node_modules")), false);
    assert.equal(r.passed, true);
    assert.equal(readFileSync(join(dest, "setup.out"), "utf8"), "ready\n");
    assert.match(bootstrapLine(r), /copied \.env, apps\/web\/\.env from .*; setup `.*` passed/);
    const failed = (await bootstrapCheckout(source, dest, { setup: "echo broken; exit 3" }))!;
    assert.deepEqual([failed.passed, failed.code, failed.tail], [false, 3, "broken"]);
    assert.match(bootstrapLine(failed), /failed \(exit 3\)/);
    // A folder with tracked files exists in a new worktree: the ignored files beside them are still copied.
    mkdirSync(join(source, "cfg"));
    mkdirSync(join(dest, "cfg"));
    writeFileSync(join(source, "cfg/tracked"), "THEIRS\n");
    writeFileSync(join(source, "cfg/local.json"), "{}\n");
    writeFileSync(join(dest, "cfg/tracked"), "MINE\n");
    assert.deepEqual((await bootstrapCheckout(source, dest, { copy: ["cfg"] }))!.copied, ["cfg"]);
    assert.equal(readFileSync(join(dest, "cfg/local.json"), "utf8"), "{}\n");
    assert.equal(readFileSync(join(dest, "cfg/tracked"), "utf8"), "MINE\n", "an existing file in it is kept");
    const slow = (await bootstrapCheckout(source, dest, { setup: "echo started; sleep 30" }, 300))!;
    assert.equal(slow.passed, false, "a setup past its time is ended and has failed");
    assert.match(slow.tail, /^started\ntimed out/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(await bootstrapCheckout("/nowhere", "/nowhere", { copy: "*.env", setup: 3 } as never), null, "a hand-edited bad setting is nothing");
  assert.equal(safePattern(".env"), true);
  for (const bad of ["/etc/passwd", "../x", "a/../../x", "", 3]) assert.equal(safePattern(bad), false, String(bad));
});

test("a leased port is held by its block, never leased twice, and other efforts' leases are skipped", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-port-"));
  try {
    mkdirSync(join(home, "efforts"));
    mkdirSync(join(home, "state/other"), { recursive: true });
    writeFileSync(join(home, "efforts/other.json"), JSON.stringify({ session: "other" }));
    writeFileSync(join(home, "state/other/state.json"), JSON.stringify({ holds: { "other-block": ["port:6001"] } }));
    const module = new URL("./checkoutRuntime.ts", import.meta.url).href;
    const core = new URL("./core.ts", import.meta.url).href;
    const program = `import assert from 'node:assert/strict';
      import {leasePort, hold} from ${JSON.stringify(module)};
      import {loadState} from ${JSON.stringify(core)};
      const cfg = {name: 'mine', state: ${JSON.stringify(join(home, "state/mine/state.json"))}, port_range: [6000, 6003]};
      const live = [{id: 'a', name: 'a', ports: [6000]}, {id: 'b', name: 'b', ports: []}];
      const probe = async (p) => p !== 6002;
      assert.equal(await leasePort(cfg, live, 'a', probe), 6003);
      await assert.rejects(leasePort(cfg, live, 'b', probe), /no free port in port_range 6000-6003/);
      assert.deepEqual(loadState(cfg).holds, {a: ['port:6003']});
      await assert.rejects(hold(cfg, () => live, 'b', ['port:6003']), /already held: port:6003 \\(held by a\\)/);
      let tries = 0;
      const later = () => (++tries > 2 ? live.filter(b => b.id !== 'a') : live);
      assert.deepEqual(await hold(cfg, later, 'b', ['port:6003', 'db:x'], true, 1), ['port:6003', 'db:x']);
      assert.equal(tries, 3, 'waited until the holder was gone');
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a bootstrap that fails removes the worktree and branch it was given, and a passing one reports its status", { skip: process.getuid?.() === 0 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-bootstrap-worktree-"));
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
  try {
    const main = join(dir, "main");
    git("init", "-q", main);
    writeFileSync(join(main, ".gitignore"), ".env\nsecret\n");
    git("-C", main, "add", ".gitignore");
    git("-C", main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    const base = git("-C", main, "rev-parse", "HEAD").trim();
    writeFileSync(join(main, ".env"), "A=1\n");
    writeFileSync(join(main, "secret"), "unreadable\n");
    chmodSync(join(main, "secret"), 0);

    const ok = join(dir, "ok");
    git("-C", main, "worktree", "add", "-q", "-b", "ok", ok, base);
    const good = await bootstrapNewWorktree(main, main, ok, "ok", base, { copy: [".env"] });
    assert.deepEqual(good.boot?.copied, [".env"]);
    assert.equal(good.pristine, "!! .env\n");

    const bad = join(dir, "bad");
    git("-C", main, "worktree", "add", "-q", "-b", "bad", bad, base);
    await assert.rejects(async () => bootstrapNewWorktree(main, main, bad, "bad", base, { copy: [".env", "secret"] }), /checkout bootstrap failed/);
    assert.equal(existsSync(bad), false, "the failed worktree is removed");
    assert.equal(git("-C", main, "branch", "--list", "bad"), "", "and its branch");
    assert.match(git("-C", main, "branch", "--list", "ok"), /ok/, "another worktree's branch is kept");
  } finally {
    try {
      chmodSync(join(dir, "main", "secret"), 0o600);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree add that fails removes only the branch it made, so the same name can be retried", { skip: process.getuid?.() === 0 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-worktree-add-"));
  const main = join(dir, "main"), admin = join(main, ".git", "worktrees");
  const git = (...args: string[]) => execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  try {
    mkdirSync(main);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    const commit = git("rev-parse", "HEAD");
    const add = (branch: string, moved = () => {}) => {
      const path = join(dir, branch);
      return withGitWorktreeAdd(main, { branch, commit, path }, () => {
        try {
          run("git", "-C", main, "worktree", "add", "-q", "-b", branch, path, commit);
        } finally {
          moved();
        }
      });
    };
    const branches = () => git("for-each-ref", "--format=%(refname:short)", "refs/heads/work", "refs/heads/mine", "refs/heads/moved", "refs/heads/hooked");

    git("branch", "mine");
    mkdirSync(admin);
    chmodSync(admin, 0o500);
    await assert.rejects(add("work"), /git: /);
    await assert.rejects(add("mine"), /already exists/);
    assert.equal(branches(), "mine", "the new branch is gone and the earlier one, at the same commit, is kept");
    await assert.rejects(add("moved", () => git("update-ref", "refs/heads/moved", git("commit-tree", "-m", "x", "HEAD^{tree}"))));
    assert.equal(branches(), "mine\nmoved", "a branch that moved meanwhile is kept");
    chmodSync(admin, 0o700);

    await add("work");
    assert.equal(existsSync(join(dir, "work", ".git")), true, "the same name works once git can");

    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(join(main, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    git("config", "core.hooksPath", join(main, ".git", "hooks"));
    await assert.rejects(add("hooked"));
    assert.equal(existsSync(join(dir, "hooked")), false, "a worktree whose checkout hook failed goes with its branch");
    assert.equal(branches(), "mine\nmoved\nwork");
  } finally {
    if (existsSync(admin)) chmodSync(admin, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree add refused for a branch that differs only in case keeps that branch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-worktree-case-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "Case"), "");
  if (!existsSync(join(dir, "case"))) return t.skip("the temp folder's filesystem is case-sensitive");
  const main = join(dir, "main"), path = join(dir, "fix");
  const git = (...args: string[]) => execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  mkdirSync(main);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("branch", "Fix");
  const commit = git("rev-parse", "HEAD");
  await assert.rejects(
    withGitWorktreeAdd(main, { branch: "fix", commit, path }, () => { run("git", "-C", main, "worktree", "add", "-q", "-b", "fix", path, commit); }),
    /already exists/,
  );
  assert.equal(git("for-each-ref", "--format=%(refname)", "refs/heads/Fix"), "refs/heads/Fix");
});

test("two efforts leasing at the same moment get different ports, and a port taken during the probe is skipped", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-port-race-"));
  try {
    mkdirSync(join(home, "efforts"));
    for (const name of ["a", "b"]) writeFileSync(join(home, "efforts", name + ".json"), JSON.stringify({ session: name, port_range: [6000, 6003] }));
    const program = `import assert from 'node:assert/strict';
      import {setTimeout as delay} from 'node:timers/promises';
      import {leasePort} from ${JSON.stringify(new URL("./checkoutRuntime.ts", import.meta.url).href)};
      import {loadConfig, loadState, updateState} from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
      const [a, b] = ['a', 'b'].map((name) => loadConfig(name));
      const slow = async () => (await delay(60), true);
      const got = await Promise.all([leasePort(a, [], 'block-a', slow), leasePort(b, [], 'block-b', slow)]);
      assert.deepEqual(got.sort(), [6000, 6001]);
      // A service still starting (a placeholder, no live block) took 6002 while it was probed.
      const taken = async (p) => (p === 6002 && updateState(a, (s) => void (s.holds['service:x'] = ['port:6002'])), true);
      assert.equal(await leasePort(a, [], 'block-a', taken), 6003);
      assert.deepEqual(loadState(a).holds, {'block-a': ['port:6000', 'port:6003'], 'service:x': ['port:6002']});
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a burst killed during setup ends the setup and removes its worktree and branch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-bootstrap-killed-"));
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
  try {
    const main = join(dir, "main"),
      tree = join(dir, "tree");
    git("init", "-q", main);
    git("-C", main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base");
    const base = git("-C", main, "rev-parse", "HEAD").trim();
    git("-C", main, "worktree", "add", "-q", "-b", "slow", tree, base);
    const program = `import {bootstrapNewWorktree} from ${JSON.stringify(new URL("./checkoutRuntime.ts", import.meta.url).href)};
      await bootstrapNewWorktree(...${JSON.stringify([main, main, tree, "slow", base])}, {setup: 'echo $$ > setup.pid; sleep 30; echo late > setup.out'});
      console.log('the burst went on');`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const ended = new Promise<[number | null, string | null]>((done) => child.on("close", (code, signal) => done([code, signal])));
    while (!existsSync(join(tree, "setup.pid")) || !readFileSync(join(tree, "setup.pid"), "utf8").trim()) await delay(20);
    const setup = Number(readFileSync(join(tree, "setup.pid"), "utf8"));
    child.kill("SIGTERM");
    assert.deepEqual(await ended, [null, "SIGTERM"], "it still ends as the signal asked");
    assert.equal(out, "");
    assert.equal(existsSync(tree), false, "the worktree is removed");
    assert.equal(git("-C", main, "branch", "--list", "slow"), "", "and its branch");
    let alive = true;
    for (let i = 0; alive && i < 50; i++, await delay(20))
      try {
        process.kill(setup, 0);
      } catch {
        alive = false;
      }
    assert.equal(alive, false, "the setup is not left running");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cancelling a worker bootstrap kills setup and removes its worktree and branch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bootstrap-abort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runGit = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  runGit("init", "-qb", "main");
  runGit("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  const base = runGit("rev-parse", "HEAD");
  const path = join(dir, "worker");
  runGit("worktree", "add", "-qb", "worker", path);
  const pid = join(dir, "setup.pid");
  const { bootstrapNewWorktree } = await import("./checkoutRuntime.ts");
  const { withCommandDeadline } = await import("./commandDeadline.ts");
  const { setTimeout: wait } = await import("node:timers/promises");
  const stop = new AbortController();
  const result = withCommandDeadline(Date.now() + 700, () => bootstrapNewWorktree(dir, dir, path, "worker", base, {
    setup: "echo $$ > " + JSON.stringify(pid) + "; sleep 300",
  }, stop.signal));
  const failed = assert.rejects(result, /checkout bootstrap failed.*interrupted/);
  let setup = 0;
  try {
    for (let i = 0; i < 200; i++) {
      const record = existsSync(pid) ? readFileSync(pid, "utf8") : "";
      // Redirection can create the file before the shell writes the PID.
      if (/^[1-9][0-9]*\n$/.test(record)) {
        setup = Number(record);
        break;
      }
      await wait(10);
    }
    assert.ok(Number.isSafeInteger(setup) && setup > 0, "the setup published its process ID");
    await wait(750); // Let the worker's command deadline expire before testing cancellation.
    process.kill(setup, 0);
  } finally {
    stop.abort();
    await failed;
  }
  assert.throws(() => process.kill(setup, 0), { code: "ESRCH" });
  assert.equal(existsSync(path), false);
  assert.equal(runGit("branch", "--list", "worker"), "");
});

test("service start leases a port, starts one block per name and cleans up; port, hold, release and retire act on it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-service-"));
  try {
    const state = join(dir, "state.json"),
      cfg = join(dir, "efforts", "svc.json");
    mkdirSync(join(dir, "efforts"));
    writeFileSync(cfg, JSON.stringify({ session: "session:svc", state, port_range: [6100, 6105] }));
    // Rex: `window new` is slow and makes a block the next snapshot lists; one named broken fails.
    writeFileSync(join(dir, "rex"), `#!${process.execPath}
      const fs = require("node:fs"), a = process.argv.slice(2), D = ${JSON.stringify(dir)};
      const made = () => (fs.existsSync(D + "/blocks") ? fs.readFileSync(D + "/blocks", "utf8").trim().split("\\n").map((l) => JSON.parse(l)) : []);
      fs.appendFileSync(D + "/calls", JSON.stringify(a) + "\\n");
      let r = {};
      if (a[0] === "session" && a[1] === "list") r = { sessions: [{ session_id: "session:svc", label: "svc" }] };
      else if (a[0] === "do") r = { blocks: made().map(([id, label]) => ({ block: { creator_name: "com.superlogical.terminal", block_id: id, label }, process: { foreground: { cwd: D } } })), view: { windows: [] } };
      else if (a[0] === "window" && a[1] === "new") {
        if (a[2] === "broken") process.exit(1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        const id = "block:" + a[2] + "-" + process.pid;
        fs.appendFileSync(D + "/blocks", JSON.stringify([id, a[2]]) + "\\n");
        r = { block_ids: [id] };
      } else if (a[0] === "block" && a[1] === "close") fs.writeFileSync(D + "/blocks", made().filter(([id]) => !a.includes(id)).map((b) => JSON.stringify(b) + "\\n").join(""));
      console.log(JSON.stringify(r));`, { mode: 0o700 });
    const env = { PATH: dir + ":/usr/bin:/bin", HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, [join(root, "bin/rex-effort"), "-e", cfg, ...args], { env }).then(
        (r) => r.stdout.trim(),
        (e) => "failed: " + e.stderr.trim(),
      );
    const holds = () => JSON.parse(readFileSync(state, "utf8")).holds;

    // One quoted line reaches sh whole; the port is in PORT and is the new block's hold.
    const web = JSON.parse(await run("service", "start", "web", "--json", "--", "cd api && npm start"));
    assert.equal(web.port, 6100);
    assert.ok(readFileSync(join(dir, "calls"), "utf8").includes('"PORT=6100","REX_EFFORT_PORT=6100","sh","-c","cd api && npm start"]'));
    assert.deepEqual(holds(), { [web.block]: ["port:6100"] });
    assert.deepEqual([web.cmd, JSON.parse(readFileSync(state, "utf8")).spawned[web.block].port], ["cd api && npm start", 6100]);

    // A start that fails leaves no placeholder holding its port.
    assert.match(await run("service", "start", "broken", "--", "true"), /^failed/);
    assert.deepEqual(holds(), { [web.block]: ["port:6100"] });

    // Two starts of one name at the same moment: one block.
    const both = await Promise.all([run("service", "start", "dup", "--", "sleep 9"), run("service", "start", "dup", "--", "sleep 9")]);
    assert.deepEqual(both.map((line) => (line.startsWith("failed") ? line : "ok")).sort(), ["failed: a block named dup already exists", "ok"]);

    assert.equal(await run("port", "--for", "web"), "6102");
    await run("hold", "web", "db:x");
    assert.match(await run("hold", "dup", "db:x"), /already held: db:x \(held by web\)/);
    assert.deepEqual(holds()[web.block], ["port:6100", "port:6102", "db:x"]);
    await run("release", "web", "db:x");
    assert.deepEqual(holds()[web.block], ["port:6100", "port:6102"]);
    // Retiring a block frees everything it held.
    assert.match(await run("retire", "web"), /^retired web/);
    assert.equal(Object.hasOwn(holds(), web.block), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
