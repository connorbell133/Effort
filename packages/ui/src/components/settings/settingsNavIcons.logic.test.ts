import assert from "node:assert/strict";
import { test } from "node:test";

import { SETTINGS_SECTION_ICONS } from "./settingsNavIcons.logic.ts";

test("gives every Settings section its own icon", () => {
  const icons = Object.values(SETTINGS_SECTION_ICONS);
  assert.equal(new Set(icons).size, icons.length);
});

test("Setup and Effort no longer share the lightning icon", () => {
  assert.notEqual(SETTINGS_SECTION_ICONS["/settings/setup"], SETTINGS_SECTION_ICONS["/settings/effort"]);
});
