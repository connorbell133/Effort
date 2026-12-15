import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectFolder } from "./projectFolder.ts";

test("the preview creates only a new named directory inside the chosen parent", async t => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "project-parent-")));
  t.after(() => rm(parent, {recursive:true, force:true}));
  for (const name of ["", "..", "../outside", "a/b", ".", " a", "a\\b"]) await assert.rejects(createProjectFolder(parent, name));
  assert.deepEqual(await readdir(parent), []);
  assert.equal(await createProjectFolder(parent, "Field Notes"), join(parent, "Field Notes"));
  await assert.rejects(createProjectFolder(parent, "Field Notes"), /already exists/);
  await symlink(parent, join(parent, "alias"));
  await assert.rejects(createProjectFolder(join(parent,"alias"), "Elsewhere"), /parent moved/);
  assert.deepEqual(await readdir(join(parent, "Field Notes")), []);
});
