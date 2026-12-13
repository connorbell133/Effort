import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { checkEffort } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { fileRoots, findTexts, isSecretPath, MAX_FILE_BYTES, readText, resolveAllowed } from "./files.ts";

const configHome = process.env.REX_EFFORT_HOME;
beforeEach(() => { delete process.env.REX_EFFORT_HOME; });
after(() => {
  if (configHome === undefined) delete process.env.REX_EFFORT_HOME;
  else process.env.REX_EFFORT_HOME = configHome;
});

/** home/ with a repo (cwd), the effort's state dir, prompts, and things that must stay out of reach. */
async function world() {
  const t = await realpath(await mkdtemp(join(tmpdir(), "files-")));
  const home = join(t, "home");
  const repo = join(home, "repo");
  const state = join(home, "state");
  const files: Record<string, string> = {
    "repo/README.md": "# Readme",
    "repo/docs/a.md": "see [b](b.md)",
    "repo/.env": "TOKEN=x",
    "repo/.env.local": "TOKEN=x",
    "repo/server.pem": "key",
    "repo/tls.key": "key",
    "repo/credentials.json": "{}",
    "repo/.git/config": "[core]",
    "repo/deep/.aws/config": "x",
    "state/Mac-app/reports/x.md": "# Report",
    "state/Other/reports/y.md": "# Other effort",
    ".rex-effort/prompts/ui.md": "prompt",
    ".ssh/id_rsa": "key",
    ".ssh/notes.md": "x",
    "secret.md": "outside every root",
  };
  for (const [p, text] of Object.entries(files)) {
    await mkdir(join(home, p, ".."), { recursive: true });
    await writeFile(join(home, p), text);
  }
  await writeFile(join(repo, "bin.dat"), Buffer.from([1, 0, 2]));
  await writeFile(join(repo, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await symlink(join(home, "secret.md"), join(repo, "escape.md")); // symlink out of the repo
  await symlink(join(repo, ".env"), join(repo, "env.md")); // a harmless name for a secret
  await symlink(join(home, ".ssh"), join(repo, "keys")); // a folder that is a secret's
  const roots = await fileRoots("Mac-app", repo, home, state);
  return { home, repo, state, roots };
}

test("roots: the block's cwd, the effort's state dir, the prompts; never home or above", async () => {
  const { home, repo, state, roots } = await world();
  assert.deepEqual(roots, [repo, join(state, "Mac-app"), join(home, ".rex-effort/prompts")]);
  assert.deepEqual(await fileRoots("Mac-app", home, home, state), [join(state, "Mac-app"), join(home, ".rex-effort/prompts")]);
  assert.deepEqual(await fileRoots("Mac-app", "/", home, state), [join(state, "Mac-app"), join(home, ".rex-effort/prompts")]);
  for (const bad of ["../x", "a/b", ".hidden", "", 3]) assert.throws(() => checkEffort(bad));
  assert.equal(checkEffort("Mac-app"), "Mac-app");
});

test("jj preview roots stop inside an enclosing repository and refuse metadata aliases", async () => {
  const { home, repo, state } = await world();
  const jj = join(repo, "workspace"), cwd = join(jj, "src");
  await mkdir(join(jj, ".jj"), { recursive: true });
  await mkdir(cwd);
  await writeFile(join(jj, ".jj/repo"), "private");
  await symlink(join(jj, ".jj/repo"), join(jj, "alias"));
  const roots = await fileRoots("Mac-app", cwd, home, state);
  assert.ok(roots.includes(jj));
  assert.ok(!roots.includes(repo));
  for (const name of ["../alias", "../.jj/repo"])
    await assert.rejects(resolveAllowed(name, cwd, roots), /refused/);
  await assert.rejects(resolveAllowed("../../README.md", cwd, roots), /outside/);
});

test("file links use the same relocated prompts directory as the CLI", async () => {
  const { home, repo, state } = await world();
  const config = join(home, "isolated-config");
  await mkdir(join(config, "prompts"), { recursive: true });
  process.env.REX_EFFORT_HOME = "~/isolated-config";
  assert.deepEqual(await fileRoots("Mac-app", repo, home, state), [repo, join(state, "Mac-app"), join(config, "prompts")]);
});

test("a link resolves absolute, ~/ and relative to the cwd", async () => {
  const { home, repo, roots } = await world();
  assert.equal(await resolveAllowed("README.md", repo, roots, home), join(repo, "README.md"));
  assert.equal(await resolveAllowed("./docs/../README.md", repo, roots, home), join(repo, "README.md"));
  assert.equal(await resolveAllowed(join(repo, "docs/a.md"), repo, roots, home), join(repo, "docs/a.md"));
  assert.equal(await resolveAllowed("~/state/Mac-app/reports/x.md", repo, roots, home), join(home, "state/Mac-app/reports/x.md"));
  assert.equal(await resolveAllowed("~/.rex-effort/prompts/ui.md", repo, roots, home), join(home, ".rex-effort/prompts/ui.md"));
});

test("refused: outside the roots, ../ and symlink escapes, secrets, folders, garbage", async () => {
  const { home, repo, roots } = await world();
  const refused: Array<[unknown, RegExp]> = [
    ["../secret.md", /outside/],
    [join(home, "secret.md"), /outside/],
    ["~/state/Other/reports/y.md", /outside/], // another effort's state
    ["escape.md", /outside/], // symlink out
    ["env.md", /secret/], // symlink to .env
    ["keys/notes.md", /secret/], // through a symlink into .ssh
    ["~/.ssh/id_rsa", /secret/],
    [".env", /secret/],
    [".env.local", /secret/],
    ["server.pem", /secret/],
    ["tls.key", /secret/],
    ["credentials.json", /secret/],
    [".git/config", /secret/],
    ["deep/.aws/config", /secret/],
    ["docs", /not a file/],
    ["missing.md", /no such file/],
    ["~/missing.md", /outside/], // missing outside the roots: not said
    ["/etc/nope", /outside/],
    ["", /a file path/],
    ["a\0b", /a file path/],
    [42, /a file path/],
    [null, /a file path/],
  ];
  for (const [p, why] of refused) await assert.rejects(resolveAllowed(p, repo, roots, home), why, String(p));
  await assert.rejects(resolveAllowed("README.md", "", roots, home), /no folder/);
});

test("secret names, case-insensitively", () => {
  for (const p of ["/r/.env", "/r/.ENV.prod", "/r/id_rsa.pub", "/r/id_ed25519", "/r/a.PEM", "/r/.SSH/x", "/r/.gnupg/x", "/r/.netrc"])
    assert.ok(isSecretPath(p), p);
  for (const p of ["/r/README.md", "/r/environment.md", "/r/.gitignore", "/r/keys.md", "/r/.github/x.yml"]) assert.ok(!isSecretPath(p), p);
});

test("readText: text capped at 1 MiB, binary refused, an image as a data URL", async () => {
  const { home, repo, roots } = await world();
  const doc = await readText("README.md", repo, roots, home);
  assert.deepEqual({ ...doc, mtime: "" }, { path: join(repo, "README.md"), kind: "text", text: "# Readme", truncated: false, mtime: "" });
  await writeFile(join(repo, "big.txt"), "a".repeat(MAX_FILE_BYTES + 10));
  const big = await readText("big.txt", repo, roots, home);
  assert.equal(big.text.length, MAX_FILE_BYTES);
  assert.equal(big.truncated, true);
  await assert.rejects(readText("bin.dat", repo, roots, home), /not a text file/);
  const img = await readText("shot.png", repo, roots, home);
  assert.equal(img.kind, "image");
  assert.match(img.text, /^data:image\/png;base64,/);
  await assert.rejects(readText("../secret.md", repo, roots, home), /outside/);
});

test("findTexts: the real path of each readable text file, null for the rest", async () => {
  const { home, repo, roots } = await world();
  assert.deepEqual(await findTexts(["README.md", "missing.md", ".env", "bin.dat", "shot.png", "escape.md"], repo, roots, home), [
    join(repo, "README.md"),
    null,
    null,
    null,
    null,
    null,
  ]);
  await assert.rejects(findTexts("README.md", repo, roots, home), /a list/);
  await assert.rejects(findTexts(Array(201).fill("README.md"), repo, roots, home), /a list/);
});
