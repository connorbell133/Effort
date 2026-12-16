import assert from "node:assert/strict";
import { test } from "node:test";

import { focusWasLost } from "./routeFocus.ts";

test("EFT-341: focus counts as lost only when nothing connected holds it", () => {
  const body = { isConnected: true } as Element;
  assert.equal(focusWasLost({ activeElement: null, body: body as HTMLElement }), true);
  assert.equal(focusWasLost({ activeElement: body, body: body as HTMLElement }), true, "on <body>: the focused row was removed");
  assert.equal(focusWasLost({ activeElement: { isConnected: false } as Element, body: body as HTMLElement }), true);
  assert.equal(focusWasLost({ activeElement: { isConnected: true } as Element, body: body as HTMLElement }), false, "a sidebar row keeps focus");
});
