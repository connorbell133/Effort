import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brief, progress } from "./tickets.ts";

test("local ticket briefs take priority and Linear image downloads stay on the uploads origin", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-tickets-")),
    key = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-token";
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, options: RequestInit) => {
    seen.push(String(input));
    assert.equal((options.headers as Record<string, string>).Authorization, "fixture-token");
    assert.equal(options.redirect, "error");
    if (String(input) === "https://uploads.linear.app/file")
      return new Response("image data", { headers: { "Content-Type": "image/jpeg" } });
    assert.equal(input, "https://api.linear.app/graphql");
    if (JSON.parse(String(options.body)).variables)
      return Response.json({
        data: {
          issue: {
            identifier: "DEV-11",
            title: "A bug",
            url: "https://linear.app/i",
            description: "![screenshot](https://uploads.linear.app/file) ![elsewhere](https://example.org/private)",
          },
        },
      });
    return Response.json({ data: { i1: { identifier: "DEV-2", state: { type: "started", name: "In progress" } } } });
  });
  try {
    writeFileSync(join(root, "child.md"), "# DEV-2 — Local text\nParent: DEV-1\n");
    assert.equal((await brief("DEV-2", root))?.title, "Local text");
    assert.equal(seen.length, 0);
    const remote = await brief("DEV-11", root, root);
    assert.match(remote!.text, /DEV-11-1\.jpg\)/);
    assert.match(remote!.text, /example\.org\/private/);
    assert.equal(readFileSync(join(root, "DEV-11-1.jpg"), "utf8"), "image data");
    assert.deepEqual(seen, ["https://api.linear.app/graphql", "https://uploads.linear.app/file"]);
    const [parent] = await progress(root, []);
    assert.equal(parent.children[0].stage, "doing");
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (key === undefined) delete process.env.LINEAR_API_KEY;
    else process.env.LINEAR_API_KEY = key;
  }
});
