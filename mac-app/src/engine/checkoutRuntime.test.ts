import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
} from "./checkoutRuntime.ts";

const blocks = [
  { id: "block-aaaaaaaa", name: "web", ports: [5173] },
  { id: "block-bbbbbbbb", name: "api", ports: [] },
];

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

test("bootstrap copies the missing ignored files, keeps existing ones, runs setup and reports it", () => {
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
    assert.equal(bootstrapCheckout(source, dest, null), null);
    assert.equal(bootstrapCheckout(source, dest, { copy: [] }), null);
    const r = bootstrapCheckout(source, dest, { copy: [".env*", "**/.env", "../outside"], setup: "test -f .env && echo ready > setup.out" })!;
    assert.deepEqual(r.copied, [".env", "apps/web/.env"]);
    assert.equal(readFileSync(join(dest, ".env.local"), "utf8"), "MINE=1\n", "an existing file is kept");
    assert.equal(existsSync(join(dest, "node_modules")), false);
    assert.equal(r.passed, true);
    assert.equal(readFileSync(join(dest, "setup.out"), "utf8"), "ready\n");
    assert.match(bootstrapLine(r), /copied \.env, apps\/web\/\.env from .*; setup `.*` passed/);
    const failed = bootstrapCheckout(source, dest, { setup: "echo broken; exit 3" })!;
    assert.deepEqual([failed.passed, failed.code, failed.tail], [false, 3, "broken"]);
    assert.match(bootstrapLine(failed), /failed \(exit 3\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(bootstrapCheckout("/nowhere", "/nowhere", { copy: "*.env", setup: 3 } as never), null, "a hand-edited bad setting is nothing");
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

test("a bootstrap that fails removes the worktree and branch it was given, and a passing one reports its status", { skip: process.getuid?.() === 0 }, () => {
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
    const good = bootstrapNewWorktree(main, main, ok, "ok", base, { copy: [".env"] });
    assert.deepEqual(good.boot?.copied, [".env"]);
    assert.equal(good.pristine, "!! .env\n");

    const bad = join(dir, "bad");
    git("-C", main, "worktree", "add", "-q", "-b", "bad", bad, base);
    assert.throws(() => bootstrapNewWorktree(main, main, bad, "bad", base, { copy: [".env", "secret"] }), /checkout bootstrap failed/);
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
