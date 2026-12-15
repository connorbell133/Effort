import assert from "node:assert/strict";
import { test } from "node:test";

import { errorText } from "./errorText.ts";

// The UI does not depend on the SDK, so this mirrors the SDK's EngineError: an Error subclass with its own name.
class EngineError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

test("an Error shows its message without the Error: prefix", () => {
  assert.equal(errorText(new Error("The directory does not exist.")), "The directory does not exist.");
});

test("an EngineError shows its message without its name", () => {
  assert.equal(errorText(new EngineError("operation_failed", "burst: profile not found")), "burst: profile not found");
});

test("a plain string shows as it is", () => {
  assert.equal(errorText("Rex is not running."), "Rex is not running.");
});

test("a string that already carries the Error: prefix loses it", () => {
  assert.equal(errorText("Error: Rex is not running."), "Rex is not running.");
});

test("Electron's IPC wrapper is dropped", () => {
  assert.equal(errorText(new Error("Error invoking remote method 'burst': Error: no such profile")), "no such profile");
});

test("other values fall back to their string form", () => {
  assert.equal(errorText(42), "42");
  assert.equal(errorText(new Error("")), "Error");
});
