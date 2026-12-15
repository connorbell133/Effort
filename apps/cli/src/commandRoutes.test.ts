import assert from "node:assert/strict";
import { test } from "node:test";
import { commandMetadata } from "./commandMetadata.ts";
import { commandRoutes } from "./commandRoutes.ts";
import starter from "../../../engine/node/starter/burst.json" with { type: "json" };
import messages from "./touchedMessages.json" with { type: "json" };

test("every published command has exactly one default route", () => {
  assert.deepEqual(Object.keys(commandRoutes).sort(), Object.keys(commandMetadata).sort());
  assert.equal(commandRoutes.doctor.owner, "local");
  assert.equal(commandRoutes.live.owner, "local");
  assert.equal(commandRoutes.serve.owner, "local");
  assert.equal(commandRoutes.init.owner, "existing");
  assert.equal(commandRoutes.touched.owner, "existing");
  assert.equal(commandRoutes.board.owner, "existing");
  assert.equal(commandRoutes.burst.owner, "bootstrap");
  assert.equal(commandRoutes.tui.owner, "bootstrap");
});

test("the independent CLI has the same edit denial text as the bundled engine", () => {
  assert.equal(messages.edit_unconfirmed, starter.texts.edit_unconfirmed);
});
