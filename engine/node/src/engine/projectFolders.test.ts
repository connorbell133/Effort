import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateProjectFoldersResult } from "./projectFolders.ts";

type Reply = { id?: number; result?: unknown; code?: string; error?: string };

const program = `
  import { serveCommand } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
  await serveCommand([]);
`;

function owner(home: string, params: unknown[]): Map<number, Reply> {
  const state = join(home, ".state");
  const bin = join(home, ".fixture-bin");
  mkdirSync(bin);
  symlinkSync("/usr/bin/mkfifo", join(bin, "mkfifo"));
  const requests = [
    { id: 1, op: "ping" },
    ...params.map((params, i) => ({ version: 1, id: i + 2, op: "project.folders", params })),
    { id: params.length + 2, op: "project.folders", path: home },
  ];
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: home,
    env: {
      HOME: home, PATH: bin,
      REX_EFFORT_HOME: join(home, ".config"), REX_EFFORT_STATE: state,
    },
    input: requests.map(r => JSON.stringify(r)).join("\n") + "\n",
    encoding: "utf8",
    timeout: 10_000,
  });
  const replies: Reply[] = output.trim().split("\n").map(line => JSON.parse(line));
  return new Map(replies.flatMap(reply => reply.id === undefined ? [] : [[reply.id, reply]]));
}

test("the private owner reads one level with Electron folder semantics while Rex is down", t => {
  const root = mkdtempSync(join(tmpdir(), "eft-folders-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const local = join(root, "local");
  const peer = join(root, "peer");
  mkdirSync(join(local, "space :% @studio", "nested"), { recursive: true });
  mkdirSync(join(local, "git", ".git"), { recursive: true });
  mkdirSync(join(local, "jj", ".jj"), { recursive: true });
  mkdirSync(join(local, ".hidden"));
  mkdirSync(join(peer, "empty"), { recursive: true });
  writeFileSync(join(local, "plain-file"), "synthetic");
  symlinkSync(join(local, "git"), join(local, "alias"));
  symlinkSync(join(local, "plain-file"), join(local, "file-alias"));
  symlinkSync(join(local, "gone"), join(local, "broken"));
  const before = readdirSync(local).filter(name => !name.startsWith("."));
  const alias = join(local, "alias");
  const replies = owner(local, [{ path: null }, { path: local + "/./space :% @studio//" }, { path: alias }]);
  const discovery = replies.get(1)?.result as { link: boolean; protocol: { operations: string[] } };
  assert.equal(discovery.link, false);
  assert.ok(discovery.protocol.operations.includes("project.folders"));
  assert.deepEqual(replies.get(2)?.result, {
    path: local, parent: root, home: local, repo: false,
    folders: [
      { name: "alias", path: join(local, "alias"), repo: true },
      { name: "git", path: join(local, "git"), repo: true },
      { name: "jj", path: join(local, "jj"), repo: true },
      { name: "space :% @studio", path: join(local, "space :% @studio"), repo: false },
    ],
  });
  const nested = join(local, "space :% @studio");
  assert.deepEqual(replies.get(3)?.result, {
    path: nested, parent: local, home: local, repo: false,
    folders: [{ name: "nested", path: join(nested, "nested"), repo: false }],
  });
  assert.deepEqual(replies.get(4)?.result, { path: alias, parent: local, home: local, repo: true, folders: [] });
  assert.equal(typeof replies.get(5)?.error, "string", "the legacy query path cannot enumerate directories");
  assert.deepEqual(readdirSync(local).filter(name => !name.startsWith(".")), before);

  const other = owner(peer, [{ path: null }, { path: join(peer, "empty") }]);
  assert.deepEqual(other.get(2)?.result, {
    path: peer, parent: root, home: peer, repo: false,
    folders: [{ name: "empty", path: join(peer, "empty"), repo: false }],
  });
  assert.deepEqual(other.get(3)?.result, {
    path: join(peer, "empty"), parent: peer, home: peer, repo: false, folders: [],
  });
});

test("the private owner refuses invalid folder parameters and nonfolders without a listing", t => {
  const home = mkdtempSync(join(tmpdir(), "eft-folders-"));
  writeFileSync(join(home, "file"), "synthetic");
  const unreadable = join(home, "unreadable");
  mkdirSync(unreadable, { mode: 0o000 });
  t.after(() => {
    chmodSync(unreadable, 0o700);
    rmSync(home, { recursive: true, force: true });
  });
  const invalid = [
    {}, { path: "" }, { path: "relative" }, { path: "/bad\0name" }, { path: 1 },
    { path: home, host: "studio" }, { path: home, recursive: true }, { path: home, effort: "Fixture" },
  ];
  const refusedPaths = [join(home, "missing"), join(home, "file")];
  // A privileged process can read regardless of the fixture's mode.
  if (process.getuid?.() !== 0) refusedPaths.push(unreadable);
  const replies = owner(home, [...invalid, ...refusedPaths.map(path => ({ path }))]);
  for (const [i, params] of invalid.entries()) {
    const reply = replies.get(i + 2);
    assert.equal(reply?.code, "invalid_request", JSON.stringify(params));
    assert.equal(reply?.result, undefined);
  }
  for (const id of refusedPaths.map((_, i) => invalid.length + 2 + i)) {
    assert.equal(replies.get(id)?.code, "operation_failed");
    assert.equal(replies.get(id)?.result, undefined);
  }
});

test("owner results must agree with the requested lexical path, home, parent and immediate children", () => {
  const home = "/synthetic/home";
  const params = { path: home + "/./browse/" };
  const child = { name: "child", path: home + "/browse/child", repo: true };
  const valid = { path: home + "/browse", parent: home, home, repo: false, folders: [child] };

  assert.ok(validateProjectFoldersResult(valid, params, home));
  assert.ok(validateProjectFoldersResult({ ...valid, path: "/", parent: null, folders: [] }, { path: "/" }, home));
  assert.ok(validateProjectFoldersResult(
    { ...valid, path: home, parent: "/synthetic", folders: [] },
    { path: null }, home,
  ));
  for (const malformed of [
    { ...valid, path: home },
    { ...valid, path: home + "/browse/" },
    { ...valid, home: "/foreign/home" },
    { ...valid, parent: "/foreign/home" },
    { ...valid, parent: null },
    { ...valid, repo: "false" },
    { ...valid, folders: [child, { ...child }] },
    { ...valid, folders: [{ ...child, path: home + "/browse/sub/child" }] },
    { ...valid, folders: [{ ...child, path: home + "/child" }] },
    { ...valid, folders: [{ ...child, name: ".private" }] },
    { ...valid, folders: [{ ...child, repo: null }] },
    { ...valid, folders: [{ ...child, contents: "invalid" }] },
    { ...valid, host: "synthetic" },
  ]) {
    assert.equal(validateProjectFoldersResult(malformed, params, home), false);
  }
});
