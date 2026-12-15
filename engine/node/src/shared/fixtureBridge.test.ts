import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureBridge as api } from "./fixtureBridge.ts";

test("sample profile edits round-trip across settings and profiles at the requested scope", async () => {
  const a = "sample-a", b = "sample-b", key = "burst.profiles.ui.model";
  const profile = async (effort: string) => (await api.profiles!(effort)).find(p => p.name === "ui")!;
  const setting = async (effort: string) => (await api.settings!(effort)).find(r => r.key === key)!;
  const initial = await setting(a);
  await api.configSet!(a, "profiles.ui.model", "shared-model", true);
  assert.equal((await profile(b)).model, "shared-model");
  await api.configSet!(a, key, "local-model");
  assert.equal((await setting(a)).value, "local-model");
  assert.equal((await setting(b)).value, "shared-model");
  assert.equal((await profile(a)).source.model, "effort");
  await api.configSet!(b, key, "other-model");
  assert.equal((await profile(a)).model, "local-model");
  assert.equal((await profile(b)).model, "other-model");
  await api.configUnset!(a, key);
  assert.equal((await profile(a)).model, "shared-model");
  await api.configUnset!(a, key, true);
  assert.deepEqual(await setting(a), initial);
});

test("sample dashboard and settings use the same scope for profile fields and defaults", async () => {
  const a = "dashboard-a", b = "dashboard-b";
  const profiles = () => api.profiles!(a);
  const before = await profiles();
  assert.deepEqual(before.map(p => p.name), ["ui", "backend", "researcher", "recorder"]);
  await api.configSet!(a, "profiles.ui.skills", '["proof"]', true);
  await api.configSet!(a, "burst.profiles.ui.skills", '["review"]');
  await api.configSet!(a, "burst.default", '"researcher"');
  assert.equal((await profiles()).find(p => p.default)?.name, "researcher");
  assert.deepEqual((await profiles()).find(p => p.name === "ui")?.skills, ["review"]);
  assert.deepEqual((await api.profiles!(b)).find(p => p.name === "ui")?.skills, ["proof"]);
  await api.configUnset!(a, "burst.profiles.ui.skills");
  assert.deepEqual((await profiles()).find(p => p.name === "ui")?.skills, ["proof"]);
  await api.configUnset!(a, "burst.default");
  assert.equal((await profiles()).find(p => p.default)?.name, before.find(p => p.default)?.name);
});

test("sample configPatch writes harness and model together; global settings leave out an effort's own", async () => {
  const a = "patch-a", key = "burst.profiles.backend";
  await api.configPatch!(a, key, { agent: "codex", model: "gpt-5" }, false);
  const backend = (await api.profiles!(a)).find(p => p.name === "backend")!;
  assert.deepEqual([backend.agent, backend.model, backend.kind, backend.source.model], ["codex", "gpt-5", "codex", "effort"]);
  assert.match(backend.command, /--model gpt-5/);
  assert.notEqual((await api.settings!(a, true)).find(r => r.key === `${key}.model`)?.value, "gpt-5");
  await api.configUnset!(a, `${key}.agent`);
  await api.configUnset!(a, `${key}.model`);
});
