import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";

import { code, projectContextText } from "./projectContext.ts";

const starter = JSON.parse(readFileSync(new URL("../../starter/burst.json", import.meta.url), "utf8"));
const texts = starter.texts.project_fields;

test("project context reads as fields, not escaped JSON, and leaves out the internal key", () => {
  const text = projectContextText({
    key: JSON.stringify(["opt-mac", "/Users/connor/core"]),
    host: "opt-mac",
    root: "/Users/connor/core",
    name: "core",
    jj_enabled: true,
    folders: [
      { path: "/Users/connor/core", repo: "acme/core", prefixes: ["EFT", "ENG-12"] },
      { path: "/Users/connor/core/docs" },
    ],
    burst: {
      default: "backend",
      profiles: { backend: { agent: "codex", skills: ["linear"], shared: false } },
      checkout_policy: { mode: "automatic", max_checkouts: 3 },
    } as never,
    linear_projects: [{ id: "abc-1", name: "Dogfood" }, { id: "def-2" }],
    conflicts: [{ key: "burst.profiles.backend.model", efforts: ["one", "two"] }],
    bootstrap: { copy: [".env"], setup: "pnpm install" },
  }, texts);
  assert.equal(
    text,
    [
      "- project `core` on host `opt-mac`, root `/Users/connor/core`",
      "- folder `/Users/connor/core` (repo `acme/core`; prefixes `EFT`, `ENG-12`)",
      "- folder `/Users/connor/core/docs`",
      "- Linear projects Dogfood (`abc-1`), `def-2`",
      "- jj diffs on",
      "- default profile `backend`",
      "- profile `backend`: agent `codex`, skills `linear`, shared `false`",
      "- checkout policy: mode `automatic`, max checkouts `3`",
      "- new checkouts: copy `.env`, setup `pnpm install`",
      "- conflicting setting `burst.profiles.backend.model` between efforts one, two",
    ].join("\n"),
  );
  assert.doesNotMatch(text, /[{}"\\]/);
});

test("a minimal project is one line per field, worded by texts.project_fields", () => {
  const minimal = {
    key: "k",
    host: "local",
    root: "/r",
    name: "r",
    folders: [{ path: "/r" }],
    burst: {},
    linear_projects: [],
    conflicts: [],
  };
  assert.equal(projectContextText(minimal, texts), "- project `r` on host `local`, root `/r`\n- folder `/r`");
  // The wording is config: a changed template changes the line, an empty one leaves it out.
  assert.equal(projectContextText(minimal, { ...texts, project: "Project {name} ({host}:{root})", folder: "" }), "Project `r` (`local`:`/r`)");
});

test("code spans hold backticks and newlines without breaking", () => {
  assert.equal(code("plain"), "`plain`");
  assert.equal(code("a`b"), "``a`b``");
  assert.equal(code("`x"), "`` `x ``");
  assert.equal(code("one\n  two"), "`one two`");
});
