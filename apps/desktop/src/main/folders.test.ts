import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listFolders } from "./folders.ts";

test("lists one level of folders, checkouts marked, files and hidden folders left out", async () => {
  const home = await mkdtemp(join(tmpdir(), "folders-"));
  try {
    await mkdir(join(home, "web", ".git"), { recursive: true });
    await mkdir(join(home, "api", ".jj"), { recursive: true });
    await mkdir(join(home, "notes"));
    await mkdir(join(home, ".cache"));
    await writeFile(join(home, "todo.txt"), "");
    await symlink(join(home, "web"), join(home, "linked"));
    await symlink(join(home, "todo.txt"), join(home, "linked-file"));

    const top = await listFolders(null, home);
    assert.equal(top.path, home);
    assert.equal(top.home, home);
    assert.equal(top.repo, false);
    assert.deepEqual(top.folders.map((f) => [f.name, f.repo]), [["api", true], ["linked", true], ["notes", false], ["web", true]]);
    assert.equal(top.folders[0]!.path, join(home, "api"));

    const web = await listFolders(join(home, "web") + "/", home);
    assert.deepEqual([web.path, web.parent, web.repo, web.folders], [join(home, "web"), home, true, []]);
    assert.equal((await listFolders("/", home)).parent, null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("says what is wrong with a path", async () => {
  const home = await mkdtemp(join(tmpdir(), "folders-"));
  try {
    await assert.rejects(listFolders("relative", home), /absolute path/);
    await assert.rejects(listFolders(join(home, "gone"), home), /is not a folder on this host/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
