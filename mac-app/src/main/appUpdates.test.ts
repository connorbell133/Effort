import assert from "node:assert/strict";
import { test } from "node:test";
import { createUpdateController } from "./appUpdates.ts";

test("two windows share one check and downloading never authorizes a restart", async () => {
  let checks = 0, downloads = 0, restarts = 0;
  const driver = {
    async checkForUpdates() { checks++; return {isUpdateAvailable: true, updateInfo: {version: "1.0.1", files: [{url: "Effort-arm64.zip", sha512: "digest"}]}}; },
    async downloadUpdate() { downloads++; },
    quitAndInstall() { restarts++; },
  };
  const updates = createUpdateController(driver, () => {});
  const first = updates.check();
  const second = updates.check();
  await Promise.all([first, second]);
  assert.equal(checks, 1);
  assert.deepEqual(updates.state(), {phase: "available", version: "1.0.1"});
  updates.restart("1.0.1");
  assert.equal(restarts, 0);
  await Promise.all([updates.download("1.0.1"), updates.download("1.0.1")]);
  assert.equal(downloads, 1);
  assert.deepEqual(updates.state(), {phase: "ready", version: "1.0.1"});
  await updates.check();
  assert.equal(checks, 2);
  assert.equal(restarts, 0);
  updates.restart("1.0.1");
  updates.restart("1.0.1");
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
  await updates.download("1.2.0");
  assert.equal(updates.state().phase, "download-error");
  fail = false;
  await updates.download("1.2.0");
  assert.equal(updates.state().phase, "ready");
});

test("Later defers that version across windows and periodic checks until a manual check or newer version", async () => {
  let version = "1.0.1";
  const updates = createUpdateController({
    async checkForUpdates() { return {isUpdateAvailable: true, updateInfo: {version, files: [{url: "Effort-arm64.zip", sha512: version}]}}; },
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
  await updates.download(version);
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

test("ready checks reconcile the native ZIP with the published version, including withdrawal and replaced bytes", async () => {
  let version = "1.0.1", digest = "A", online = true, eligible = true, corrupt = false;
  let checks = 0, downloads = 0;
  const restarted: string[] = [];
  let selected = "", nativeTarget = "";
  const updates = createUpdateController({
    async checkForUpdates() {
      checks++;
      if (!online) throw Error("offline");
      if (eligible) selected = digest;
      return {isUpdateAvailable: eligible, updateInfo: {version, files: [{url: version + "-arm64.zip", sha512: digest}]}};
    },
    async downloadUpdate() {
      downloads++;
      if (corrupt) throw Error("checksum");
      nativeTarget = selected;
    },
    quitAndInstall() { restarted.push(nativeTarget); },
  }, () => {});
  await updates.check();
  await updates.download(version);
  updates.defer();
  await updates.check();
  assert.equal(checks, 2);
  assert.equal(updates.notice().phase, "idle");
  online = false;
  await updates.check(true);
  assert.deepEqual(updates.state(), {phase: "ready", version, offline: true});
  online = true;
  version = "1.0.2"; digest = "B";
  await updates.check();
  assert.deepEqual(updates.notice(), {phase: "available", version});
  updates.restart("1.0.1");
  await updates.download("1.0.1");
  assert.equal(downloads, 1);
  version = "1.0.1"; digest = "A";
  await updates.check(true);
  assert.equal(updates.state().phase, "ready");
  digest = "replacement";
  await updates.check();
  assert.equal(updates.state().phase, "available");
  corrupt = true;
  await updates.download(version);
  digest = "A";
  await updates.check();
  assert.equal(updates.state().phase, "available", "a failed replacement may have cleared the old native cache");
  corrupt = false;
  await updates.download(version);
  eligible = false; version = "1.0.0";
  await updates.check();
  updates.restart("1.0.1");
  assert.deepEqual(restarted, []);
  online = false;
  await updates.check(true);
  assert.equal(updates.state().phase, "check-error");
  online = true; eligible = true; version = "1.0.2"; digest = "B";
  await updates.check(true);
  await updates.download(version);
  updates.restart("1.0.1");
  updates.restart("1.0.2");
  assert.deepEqual(restarted, ["B"]);
});
