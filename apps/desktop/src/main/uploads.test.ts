import assert from "node:assert/strict";
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { MAX_UPLOAD_BYTES } from "../../../../engine/node/src/shared/attachments.ts";
import { isUploadPath, readUpload, safeName, saveUpload, uploadDir } from "./uploads.ts";

test("names are one safe path segment: no separators, no dotfiles, no spaces", () => {
  assert.equal(safeName("Screenshot 2000-01-01 at 12.00.png"), "Screenshot-2000-01-01-at-12.00.png");
  assert.equal(safeName("../../etc/passwd"), "passwd");
  assert.equal(safeName("..\\..\\win.ini"), "win.ini");
  assert.equal(safeName(".env"), "env");
  assert.equal(safeName("..."), "file");
  assert.equal(safeName(""), "file");
  assert.equal(safeName("naïve résumé.pdf"), "na-ve-r-sum-.pdf");
  const long = safeName(`${"a".repeat(300)}.png`);
  assert.equal(long.length, 100);
  assert.ok(long.endsWith(".png"));
  assert.equal(uploadDir("Demo", "block:00000003-0000-4000", "/s"), "/s/Demo/uploads/00000003");
  assert.equal(uploadDir("../x", "block:../../..", "/s"), "/s/x/uploads/file");
});

test("an upload lands inside the block's uploads dir, never overwrites, and is capped", async () => {
  const root = await mkdtemp(join(tmpdir(), "uploads-"));
  const b64 = Buffer.from("hello").toString("base64");
  const a = await saveUpload("Demo", "block:00000003-e94c", "../../evil name.txt", b64, root);
  const b = await saveUpload("Demo", "block:00000003-e94c", "../../evil name.txt", b64, root);
  assert.notEqual(a, b);
  for (const p of [a, b]) {
    assert.equal(dirname(p), join(root, "Demo/uploads/00000003"));
    assert.match(p, /\/\d{8}-\d{6}-(2-)?evil-name\.txt$/);
    assert.ok(isUploadPath(p, root));
    assert.equal(await readFile(p, "utf8"), "hello");
  }
  const over = Buffer.alloc(MAX_UPLOAD_BYTES + 1).toString("base64");
  await assert.rejects(saveUpload("e", "block:1", "big.bin", over, root), /larger than 25 MB/);
  await assert.rejects(saveUpload("e", "block:1", "big.bin", "A".repeat(MAX_UPLOAD_BYTES * 2), root), /larger than/);
});

test("file() serves uploaded images only: not other paths, not symlinks out, not non-images", async () => {
  const root = await mkdtemp(join(tmpdir(), "uploads-"));
  const png = await saveUpload("e", "block:00000003", "shot.png", Buffer.from("PNG").toString("base64"), root);
  assert.equal(await readUpload(png, root), `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`);
  const txt = await saveUpload("e", "block:00000003", "notes.txt", "aGk=", root);
  await assert.rejects(readUpload(txt, root), /not an uploaded image/);
  const outside = join(root, "secret.png");
  await writeFile(outside, "x");
  await assert.rejects(readUpload(outside, root), /not an uploaded image/);
  const link = join(dirname(png), "link.png");
  await symlink(outside, link);
  await assert.rejects(readUpload(link, root), /not an uploaded image/);
  assert.ok(!isUploadPath(join(root, "e/uploads/00000003/../../../x.png"), root));
  assert.ok(!isUploadPath(join(root, "e/state.json"), root));
  assert.ok(!isUploadPath("/etc/passwd", root));
});
