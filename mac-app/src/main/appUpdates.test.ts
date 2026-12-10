import assert from "node:assert/strict";
import { test } from "node:test";
import { createUpdateController } from "./appUpdates.ts";

test("two windows share one check and downloading never authorizes a restart", async () => {
  let checks = 0, downloads = 0, restarts = 0;
  const driver = {
    async checkForUpdates() { checks++; return {isUpdateAvailable: true, updateInfo: {version: "1.0.1"}}; },
    async downloadUpdate() { downloads++; },
    quitAndInstall() { restarts++; },
  };
  const updates = createUpdateController(driver, () => {});
  const first = updates.check();
  const second = updates.check();
  await Promise.all([first, second]);
  assert.equal(checks, 1);
  assert.deepEqual(updates.state(), {phase: "available", version: "1.0.1"});
  updates.restart();
  assert.equal(restarts, 0);
  await Promise.all([updates.download(), updates.download()]);
  assert.equal(downloads, 1);
  assert.deepEqual(updates.state(), {phase: "ready", version: "1.0.1"});
  await updates.check();
  assert.equal(checks, 1);
  assert.equal(restarts, 0);
  updates.restart();
  updates.restart();
  assert.equal(restarts, 1);
  updates.installError();
  assert.equal(updates.state().phase, "install-error");
});

test("offline, current and failed download each allow another attempt", async () => {
  let fail = true;
  let available = false;
  const updates = createUpdateController({
    async checkForUpdates() {
      if (fail) throw Error("offline");
      return {isUpdateAvailable: available, updateInfo: {version: "1.2.0"}};
    },
    async downloadUpdate() { if (fail) throw Error("checksum"); },
    quitAndInstall() {},
  }, () => {});
  await updates.check();
  assert.equal(updates.state().phase, "check-error");
  fail = false;
  await updates.check();
  assert.equal(updates.state().phase, "current");
  available = true;
  await updates.check();
  fail = true;
  await updates.download();
  assert.equal(updates.state().phase, "download-error");
  fail = false;
  await updates.download();
  assert.equal(updates.state().phase, "ready");
});

test("Later defers that version across windows and periodic checks until a manual check or newer version", async () => {
  let version = "1.0.1";
  const updates = createUpdateController({
    async checkForUpdates() { return {isUpdateAvailable: true, updateInfo: {version}}; },
    async downloadUpdate() {},
    quitAndInstall() {},
  }, () => {});
  await updates.check();
  updates.defer();
  await updates.check();
  assert.equal(updates.notice().phase, "idle");
  await updates.check(true);
  assert.equal(updates.notice().phase, "available");
  updates.defer();
  version = "1.0.2";
  await updates.check();
  assert.deepEqual(updates.notice(), {phase: "available", version});
  await updates.download();
  updates.defer();
  assert.equal(updates.notice().phase, "idle");
  await updates.check(true);
  assert.equal(updates.notice().phase, "ready");
});

test("the public provider's empty releases feed gets a first-release message", async () => {
  const updates = createUpdateController({
    async checkForUpdates() {
      throw Object.assign(Error("No published versions on GitHub"), {code: "ERR_XML_MISSED_ELEMENT"});
    },
    async downloadUpdate() {},
    quitAndInstall() {},
  }, () => {});
  await updates.check();
  assert.equal(updates.state().phase, "unpublished");
});
