import assert from "node:assert/strict";
import { test } from "node:test";
import { composeMessage, formatSize, isImageName, pasteAttaches, splitUploads, uploadOnce } from "./attachments.ts";

const png = "/fixture/home/.local/state/rex-effort/Demo/uploads/00000003/20000101-120000-shot.png";
const txt = "/fixture/home/.local/state/rex-effort/Demo/uploads/00000003/20000101-120000-notes.txt";

test("a message is the text, then one upload path per line; the transcript splits them back", () => {
  assert.equal(composeMessage("  look at these \n", [png, txt]), `look at these\n${png}\n${txt}`);
  assert.equal(composeMessage("", [png]), png);
  assert.equal(composeMessage("hi", []), "hi");
  assert.deepEqual(splitUploads(composeMessage("look\nat these", [png, txt])), { text: "look\nat these", paths: [png, txt] });
  // Only upload paths, on lines of their own.
  assert.deepEqual(splitUploads(`see ${png}`), { text: `see ${png}`, paths: [] });
  assert.deepEqual(splitUploads("/etc/passwd"), { text: "/etc/passwd", paths: [] });
});

test("pastes attach files, unless they carry real text", () => {
  assert.ok(pasteAttaches(["image.png"], ""));
  assert.ok(pasteAttaches(["a.png", "b.txt"], "a.png\nb.txt")); // a Finder copy
  assert.ok(!pasteAttaches([], "hello"));
  assert.ok(!pasteAttaches(["image.png"], "some words")); // rich text with a picture of itself
});

test("sizes and image names", () => {
  assert.equal(formatSize(0), "0 bytes");
  assert.equal(formatSize(1), "1 KB");
  assert.equal(formatSize(1024 * 1024 * 2.5), "2.5 MB");
  assert.ok(isImageName("a.JPG") && isImageName("x.webp"));
  assert.ok(!isImageName("a.svg") && !isImageName(".png") && !isImageName("png"));
});

test("uploadOnce: a retry after a failure sends the same paths and uploads only what is missing", async () => {
  const calls: string[] = [];
  let fail = true;
  const upload = async (a: { name: string }) => {
    calls.push(a.name);
    if (a.name === "b" && fail) throw new Error("disk full");
    return `/up/${a.name}`;
  };
  const chips: { name: string; path?: string }[] = [{ name: "a" }, { name: "b" }];
  await assert.rejects(uploadOnce(chips, upload));
  fail = false;
  assert.deepEqual(await uploadOnce(chips, upload), ["/up/a", "/up/b"]);
  assert.deepEqual(await uploadOnce(chips, upload), ["/up/a", "/up/b"]); // the send failed: no upload again
  assert.deepEqual(calls, ["a", "b", "b"]);
});
