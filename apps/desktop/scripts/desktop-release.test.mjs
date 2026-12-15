import assert from "node:assert/strict";
import test from "node:test";
import { desktopRelease } from "./desktop-release.mjs";

test("a candidate build reports its candidate tag, and other builds the package version", () => {
  assert.equal(desktopRelease("0.1.3", "v0.1.4-rc.2"), "0.1.4-rc.2");
  assert.equal(desktopRelease("0.1.4", "v0.1.4"), "0.1.4");
  assert.equal(desktopRelease("0.1.3"), "0.1.3");
  assert.equal(desktopRelease("0.1.3", "v0.1.4-rc.2-allocation"), "0.1.3");
});
