import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { desktopUserData, profileInUse } from "./profile.ts";

const appData = "/Users/me/Library/Application Support";
const name = "rex-effort-mac";

test("the installed app keeps its profile folder, so its saved settings and drafts carry over", () => {
  assert.equal(desktopUserData({ packaged: true, appData, name }), join(appData, "rex-effort-mac"));
});

test("a checkout's desktop never shares the installed app's profile folder", () => {
  const dev = desktopUserData({ packaged: false, appData, name });
  assert.equal(dev, join(appData, "rex-effort-mac-dev"));
  assert.notEqual(dev, desktopUserData({ packaged: true, appData, name }));
});

test("REX_EFFORT_USER_DATA picks the folder for either build", () => {
  for (const packaged of [true, false])
    assert.equal(desktopUserData({ packaged, appData, name, override: "/tmp/check/app" }), "/tmp/check/app");
  assert.equal(desktopUserData({ packaged: false, appData, name, override: "" }), join(appData, "rex-effort-mac-dev"));
});

test("a refused second desktop says which profile is open and how to run beside it", () => {
  for (const windowless of [false, true]) {
    const said = profileInUse("/p/rex-effort-mac", windowless);
    assert.match(said, /\/p\/rex-effort-mac/);
    assert.match(said, /REX_EFFORT_USER_DATA/);
  }
});

// The main process can't run under node --test, so this checks its order: the folder is chosen and locked before
// anything else starts, and a desktop that doesn't hold the lock starts nothing.
test("the main process sets the profile and takes its lock before Electron is ready", () => {
  const main = readFileSync(join(import.meta.dirname, "index.ts"), "utf8");
  const at = (needle: string) => {
    const i = main.indexOf(needle);
    assert.ok(i >= 0, `index.ts has ${needle}`);
    return i;
  };
  const setPath = at('app.setPath("userData", userData)');
  assert.ok(main.slice(at("const userData = desktopUserData("), setPath).includes("packaged: app.isPackaged"));
  const lock = at("app.requestSingleInstanceLock()");
  assert.ok(setPath < lock, "the lock lives in the userData folder, so the folder is set first");
  assert.ok(lock < at("app.whenReady()"));
  assert.ok(lock < at("desktopDiagnostics("), "nothing starts before the lock");
  assert.match(main, /if \(!ownsProfile\) \{[^}]*app\.exit\(/);
  assert.match(main, /app\.whenReady\(\)\.then\(\(\) => \{\s*if \(!ownsProfile\) return;/);
  assert.match(main, /app\.on\("second-instance"/);
  assert.equal(main.match(/app\.setPath\("userData"/g)?.length, 1, "no other path overrides the profile");
});
