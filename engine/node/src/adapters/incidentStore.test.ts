import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addIncident, emptyIncidentPreview, parseIncidentPreview } from "../shared/incidents.ts";
import { desktopIncidentStore, readDesktopIncidents } from "./incidentStore.ts";

const leak = "SEED_SECRET https://private.example /private/repo token-abc123 terminal-content";
const error = { code: "renderer.boundary", frame: "renderer.dashboard" } as const;
const start = Date.UTC(2026, 0, 1);

test("desktop history survives restart, coordinates two app profiles and excludes unrecognized fields on disk", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-incidents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "desktop-incidents.json");
  assert.equal(readDesktopIncidents(dir, start), null);
  writeFileSync(path, JSON.stringify({
    version: 1, scope: "desktop", evictedGroups: 0,
    incidents: [{ ...error, build: "1.2.3", firstSeen: start, lastSeen: start, count: 1, days: [], url: leak }],
  }), { mode: 0o600 });
  const store = desktopIncidentStore(dir, "1.2.3", () => start);
  const secondProfile = desktopIncidentStore(dir, "1.2.3", () => start);
  assert.deepEqual((await store.preview()).incidents, []);
  await Promise.all([store.record(error), secondProfile.record(error)]);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(!readFileSync(path, "utf8").includes(leak));
  const checked = await desktopIncidentStore(dir, "1.2.3", () => start).preview();
  assert.equal(checked.incidents[0]?.count, 2);
  assert.deepEqual(readDesktopIncidents(dir, start), checked);
  assert.deepEqual(parseIncidentPreview(checked, "browser", start), emptyIncidentPreview("browser"));
});

test("desktop history readers skip nonprivate, linked and oversized journals", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-incidents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "desktop-incidents.json");
  const target = join(dir, "target.json");
  const seeded = JSON.stringify(addIncident(emptyIncidentPreview("desktop"), error, "1.2.3", start));
  const store = desktopIncidentStore(dir, "1.2.3", () => start);
  writeFileSync(target, seeded, { mode: 0o600 });
  symlinkSync(target, path);
  assert.equal(readDesktopIncidents(dir, start), null);
  assert.deepEqual(await store.preview(), emptyIncidentPreview("desktop"));
  rmSync(path);
  writeFileSync(path, seeded);
  chmodSync(path, 0o644);
  assert.equal(readDesktopIncidents(dir, start), null);
  assert.deepEqual(await store.preview(), emptyIncidentPreview("desktop"));
  rmSync(path);
  writeFileSync(path, seeded + " ".repeat(100_000), { mode: 0o600 });
  assert.equal(readDesktopIncidents(dir, start), null);
  assert.deepEqual(await store.preview(), emptyIncidentPreview("desktop"));
});
