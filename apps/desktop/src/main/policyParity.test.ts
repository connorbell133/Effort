import assert from "node:assert/strict";
import { test } from "node:test";

import * as engine from "../../../../engine/node/src/shared/settingsPolicy.ts";
import * as shared from "@effort/ui/settings-policy";

// The engine enforces the scoped settings policy; the renderer reads the shared copy to show what a browser cannot change
// as read-only (EFT-280). They must agree on every key, or the browser offers an edit the engine refuses.
const keys = [
  "theme", "auto_detach", "nudge_after", "since_days", "dictation_vocabulary", "session", "state", "burst.hosts",
  "burst.default", "burst.model_favorites", "burst.dictation_model", "burst.texts.kickoff", "burst.texts", "burst.checkout_policy",
  "burst.checkout_policy.mode", "burst.checkout_policy.max_checkouts", "burst.profiles.writer", "burst.profiles.writer.model",
  "burst.profiles.writer.agent", "burst.profiles.writer.models", "burst.profiles.writer.mcp", "burst.profiles.writer.readonly",
  "burst.agents", "burst.agents.claude", "burst.agents.claude.cmd", "burst.agents.claude.model", "burst.agents.claude.dialogs",
  "burst.agents.claude.kind", "burst.profiles.__proto__", "burst.prompts", "nudges", "burst.nudges.idle",
];

test("the renderer's settings policy matches the engine's for every scope", () => {
  for (const key of keys) for (const global of [false, true])
    assert.equal(shared.scopedSettingEditable(key, global), engine.scopedSettingEditable(key, global), `${key} global=${global}`);
  const profiles = ['{"agent":"codex","model":"gpt"}', '{"mcp":"x"}', '{"readonly":true}', '{"skills":["a"]}', "nope"];
  for (const value of profiles) for (const global of [false, true])
    assert.equal(shared.scopedSettingSetEditable("burst.profiles.writer", value, global),
      engine.scopedSettingSetEditable("burst.profiles.writer", value, global), value);
});

test("the two policy files are the same code, so a change to one shows up here", async () => {
  const { readFile } = await import("node:fs/promises");
  const body = async (url: URL) => (await readFile(url, "utf8")).replace(/^(\/\/.*\n|\n)*/, "");
  assert.equal(await body(new URL("../../../../packages/ui/src/shared/settingsPolicy.ts", import.meta.url)),
    await body(new URL("../../../../engine/node/src/shared/settingsPolicy.ts", import.meta.url)));
});
