import assert from "node:assert/strict";
import { test } from "node:test";

import { holdAppInert } from "./appInert.ts";

test("EFT-349: the app stays inert until the last open modal lets go, and a release counts once", () => {
  const root = { inert: false };
  const doc = { getElementById: (id: string) => (id === "root" ? root : null) } as unknown as Document;
  const sheet = holdAppInert(doc);
  assert.equal(root.inert, true);
  const dialog = holdAppInert(doc); // a dialog opened over the sheet
  sheet();
  sheet(); // released twice (an effect re-run): still one release
  assert.equal(root.inert, true, "the dialog still holds it");
  dialog();
  assert.equal(root.inert, false);
  const none = { getElementById: () => null } as unknown as Document;
  assert.doesNotThrow(() => holdAppInert(none)());
});
