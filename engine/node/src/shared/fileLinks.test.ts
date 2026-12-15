import assert from "node:assert/strict";
import { test } from "node:test";
import { appPath, codePath, fenced, isLocalHref, languageOf, linkFilePaths, linkifyText, type MdNode, pathCandidates, resolveHref } from "./fileLinks.ts";

test("candidates: absolute, ~/, relative and bare names with an extension; not URLs, versions or words", () => {
  const text = [
    "Report: ~/.local/state/rex-effort/Mac-app/reports/sample-parser.md. All checks met.",
    "See /fixture/home/x/README.md, `src/main/files.ts:12` and [the brief](../briefs/b.md).",
    "Edit package.json; run ./scripts/check.mjs",
    "Not https://github.com/o/r/blob/main/a.md nor v1.2.3, and/or e.g. 50% or //cdn/x.js or ~nope.md",
  ].join("\n");
  assert.deepEqual(pathCandidates(text), [
    "~/.local/state/rex-effort/Mac-app/reports/sample-parser.md",
    "/fixture/home/x/README.md",
    "src/main/files.ts",
    "../briefs/b.md",
    "package.json",
    "./scripts/check.mjs",
    "e.g",
  ]);
  assert.deepEqual(pathCandidates("a README.md and README.md"), ["README.md"]);
});

test("linkifyText splits around known paths only", () => {
  const known = new Map([["README.md", "/r/README.md"]]);
  assert.deepEqual(linkifyText("see README.md. and x.md", known), ["see ", { raw: "README.md", path: "/r/README.md" }, ". and x.md"]);
  assert.deepEqual(linkifyText("nothing here", known), ["nothing here"]);
});

test("the remark transform links text paths, not inside links or code", () => {
  const known = new Map([["a.md", "/r/a.md"]]);
  const tree: MdNode = {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", value: "open a.md now" }, { type: "inlineCode", value: "a.md" }] },
      { type: "link", url: "x", children: [{ type: "text", value: "a.md" }] },
    ],
  };
  linkFilePaths(tree, known);
  assert.deepEqual(tree.children![0]!.children, [
    { type: "text", value: "open " },
    { type: "link", url: "/r/a.md", data: { hProperties: { "data-file": "/r/a.md" } }, children: [{ type: "text", value: "a.md" }] },
    { type: "text", value: " now" },
    { type: "inlineCode", value: "a.md" },
  ]);
  assert.deepEqual(tree.children![1], { type: "link", url: "x", children: [{ type: "text", value: "a.md" }] });
});

test("document links resolve against the document's folder", () => {
  assert.equal(resolveHref("/r/docs", "../b.md#part"), "/r/b.md");
  assert.equal(resolveHref("/r/docs", "./img/shot%201.png?x=1"), "/r/docs/img/shot 1.png");
  assert.equal(resolveHref("/r", "../../../etc/passwd"), "/etc/passwd"); // textual: the bridge decides
  assert.equal(resolveHref("/r/docs", "/abs.md"), "/abs.md");
  assert.equal(resolveHref("/r/docs", "~/x.md"), "~/x.md");
  assert.ok(isLocalHref("b.md") && isLocalHref("/a/b.md") && isLocalHref("../x.md"));
  assert.ok(!isLocalHref("https://x") && !isLocalHref("mailto:a@b") && !isLocalHref("#top") && !isLocalHref("//cdn/x") && !isLocalHref(""));
});

test("source view: language by extension, a fence no backtick run closes", () => {
  assert.equal(languageOf("/r/a.ts"), "ts");
  assert.equal(languageOf("/r/Dockerfile"), "dockerfile");
  assert.equal(languageOf("/r/LICENSE"), "text");
  assert.equal(fenced("x ``` y", "md"), "````md\nx ``` y\n````\n");
  assert.equal(fenced("a\n", "py"), "```py\na\n```\n");
  assert.equal(codePath(" src/a.ts:12:3 "), "src/a.ts");
});

test("appPath: the page's own origin routes in place (block, file deep link); other sites, /bridge, relative and file:// do not", () => {
  const page = "https://mac.example-tailnet.ts.net/local/Mac-app/abc";
  assert.equal(appPath("https://mac.example-tailnet.ts.net/local/Mac-app/b1?file=%2Fr%2Fa.md#x", page), "/local/Mac-app/b1?file=%2Fr%2Fa.md#x");
  assert.equal(appPath("https://mac.example-tailnet.ts.net/", page), "/");
  assert.equal(appPath("https://github.com/o/r/pull/1", page), null);
  assert.equal(appPath("http://mac.example-tailnet.ts.net/local/E", page), null); // another origin: the scheme differs
  assert.equal(appPath("https://mac.example-tailnet.ts.net/bridge/portfolio", page), null);
  assert.equal(appPath("https://mac.example-tailnet.ts.net/bridge", page), null);
  assert.equal(appPath("/local/Mac-app/b1", page), null);
  assert.equal(appPath("docs/a.md", page), null);
  assert.equal(appPath("mailto:a@b.c", page), null);
  // Electron's built window is file://: an http link is never its own page.
  assert.equal(appPath("https://mac.example-tailnet.ts.net/local/E", "file:///app/out/renderer/index.html#/local/E"), null);
});
