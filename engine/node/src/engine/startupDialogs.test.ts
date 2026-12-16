import assert from "node:assert/strict";
import { test } from "node:test";
import { dialogStep, pickers } from "./startupDialogs.ts";

// Claude Code 2.1.346's folder-trust picker, as a tester captured it (EFT-312): "No, exit" is highlighted first.
const claudeNoFirst = `
 Do you trust the files in this folder?

 /Users/me/clone

 ❯ No, exit
   Yes, I trust this folder

 enter to confirm · esc to cancel
`;
const claudeYesFirst = claudeNoFirst.replace(" ❯ No, exit\n   Yes, I trust this folder", "   No, exit\n ❯ Yes, I trust this folder");
// Codex's trust picker (codex-rs tui/src/onboarding/trust_directory.rs), with either row highlighted.
const codex = (trust: boolean) => `
  Folder access
  /Users/me/clone

  Trust this folder? Codex can read, edit, and run files here,
  subject to your permission settings. Folder settings can run code
  automatically, even without a model request. Continue only if you
  trust these files. Your trust decision will be saved.

${trust ? "›" : " "} 1. Trust and continue
${trust ? " " : "›"} 2. Quit

  enter continue · esc quit
`;

test("a picker's rows and highlighted row are read from the cursor glyph, numbered or not", () => {
  assert.deepEqual(pickers(claudeNoFirst), [{ rows: ["No, exit", "Yes, I trust this folder"], cursor: 0 }]);
  assert.deepEqual(pickers(codex(false)), [{ rows: ["Trust and continue", "Quit"], cursor: 1 }]);
  // A harness's composer, one highlighted line on its own, is no picker.
  assert.deepEqual(pickers("╭──╮\n❯ Reply OK\n\n  ? for shortcuts"), []);
});

test("a dialog's key goes only once the cursor is on the row it names (EFT-312)", () => {
  // On main this pressed Enter on "No, exit", and the burst quit.
  assert.deepEqual(dialogStep(claudeNoFirst, "Yes, I trust this folder", "enter"), { press: ["down"], answered: false });
  assert.deepEqual(dialogStep(claudeYesFirst, "Yes, I trust this folder", "enter"), { press: ["enter"], answered: true });
  assert.deepEqual(dialogStep(codex(false), "Trust and continue", "enter"), { press: ["up"], answered: false });
  assert.deepEqual(dialogStep(codex(true), "Trust and continue", "enter"), { press: ["enter"], answered: true });
});

test("a picker that does not offer the dialog's text as a choice is left for the person", () => {
  // The starter's old Codex entry named the question: Enter on it would take whichever row Codex highlighted.
  const step = dialogStep(codex(false), "Trust this folder?", "enter");
  assert.ok("leave" in step);
  assert.match(step.leave, /not one of the choices on screen \(Trust and continue · Quit\)/);
  // A numbered row with no cursor glyph: its highlight is drawn in colour, which the screen text does not carry.
  assert.ok("leave" in dialogStep("Trust?\n  1. Yes\n  2. No\n", "Yes", "enter"));
});

test("a dialog with no picker on screen takes its key as before", () => {
  assert.deepEqual(dialogStep("Press Enter to continue\n", "Press Enter to continue", "enter"), { press: ["enter"], answered: true });
});
