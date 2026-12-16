import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultSettingsEffort, effortSettingCopy, effortSettingText, settingsEfforts } from "./effortSettings.logic.ts";

// The keys Settings → Effort lists: the engine's effort defaults (core.ts) less those the project dashboard owns.
const effortKeys = [
  "ticket", "since_days", "orchestrator", "ask_marker", "kickoff", "interval", "folders", "tickets", "recorder",
  "theme", "auto_detach", "agent_cmd", "done_marker", "notify_orchestrator", "nudge_max", "proof_marker", "roles",
  "role_folders", "merge_ready", "typing_marker", "screen_chrome", "nudge_after", "pr_poll_seconds", "board_window",
  "dictation_vocabulary", "port_range",
];

test("gives every effort setting a plain label and a description", () => {
  for (const key of effortKeys) {
    const { label, description } = effortSettingText(key);
    assert.doesNotMatch(label, /_/, key);
    assert.ok(description, key);
  }
});

test("labels no key that the page does not list", () => {
  assert.deepEqual(Object.keys(effortSettingCopy).filter((k) => !effortKeys.includes(k)), []);
});

test("an unknown setting (a newer host's) reads as words, never as its raw key", () => {
  assert.deepEqual(effortSettingText("new_thing"), { label: "New thing", description: "" });
  assert.deepEqual(effortSettingText("a.b.c"), { label: "C", description: "" });
});

test("the Settings effort picker lists only efforts, not an un-adopted Rex session (EFT-260)", () => {
  const board = [
    { name: "Effort App", effort: false, live: true },
    { name: "Team Lead", effort: true, live: true },
    { name: "qa-throwaway", effort: true, live: false },
  ];
  assert.deepEqual(settingsEfforts(board).map((e) => e.name), ["Team Lead", "qa-throwaway"]);
  assert.equal(defaultSettingsEffort(board), "Team Lead");
  assert.equal(defaultSettingsEffort([board[0]!]), "Effort App");
  assert.equal(defaultSettingsEffort([]), null);
});
