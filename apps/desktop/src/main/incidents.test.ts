import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  addIncident, emptyIncidentPreview, INCIDENT_DAY_LIMIT, INCIDENT_GROUP_LIMIT, parseIncidentPreview, parseRendererIncident,
  type IncidentEvent, type RendererIncident,
} from "../../../../engine/node/src/shared/incidents.ts";
import { desktopIncidentStore, readDesktopIncidents } from "../../../../engine/node/src/adapters/incidentStore.ts";
import { windowHealth } from "./windowHealth.ts";

const leak = "SEED_SECRET https://private.example /private/repo token-abc123 terminal-content";
const error = { code: "renderer.boundary", frame: "renderer.dashboard" } as const;
const start = Date.UTC(2026, 0, 1);
const day = 86_400_000;

test("incident records strictly validate input, bound history and allow one UI outcome for each correlation", () => {
  assert.equal(parseRendererIncident({ ...error, message: leak }), undefined);
  assert.equal(parseRendererIncident({ ...error, frame: leak }), undefined);
  assert.equal(parseRendererIncident({ code: "electron.renderer-crash", frame: "electron.window" }), undefined);
  const ui = {
    code: "ui.stale-view", frame: "ui.burst-confirmation", correlation: "incident-630142a8-4257-4a43-8daa-fb970ed0bc52",
    phase: "queued", revision: "unchanged", cause: "not_in_board",
  } as const satisfies RendererIncident;
  assert.equal(parseRendererIncident({ ...ui, correlation: ui.correlation.slice("incident-".length) }), undefined);
  let preview = addIncident(emptyIncidentPreview("browser"), error, leak, start);
  const received = addIncident(preview, ui, "1.2.3", start);
  assert.strictEqual(addIncident(received, ui, "1.2.3", start + 5), received);
  const recovered = addIncident(received, { ...ui, code: "ui.recovered", revision: "advanced" }, "1.2.3", start + 6);
  assert.equal(recovered.incidents.filter(row => "correlation" in row && row.correlation === ui.correlation).length, 2);
  assert.equal(preview.incidents[0]!.build, "unknown");
  for (let i = 1; i < 60; i++) preview = addIncident(preview, error, "1.2.3", start + day * i);
  assert.equal(preview.incidents[0]!.count, 59);
  assert.equal(preview.incidents[0]!.days.length, INCIDENT_DAY_LIMIT);
  for (let i = 1; i <= 60; i++) preview = addIncident(preview, error, `1.0.${i}`, start + day * 60);
  assert.equal(preview.incidents.length, INCIDENT_GROUP_LIMIT);
  assert.equal(preview.evictedGroups, 22);
  assert.ok(!JSON.stringify(preview).includes(leak));
});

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

test("window health distinguishes crashes and hang episodes from expected teardown", () => {
  const events: IncidentEvent[] = [];
  let quitting = false;
  const health = windowHealth(event => events.push(event), () => quitting);
  health.loadFailed(-3, true);
  health.loadFailed(-2, false);
  health.preloadFailed();
  health.loadFailed(-2, true); // one observation of the same failed boot
  health.exited("clean-exit");
  health.unresponsive();
  health.unresponsive();
  health.responsive();
  health.unresponsive();
  health.exited("oom");
  health.close();
  health.exited("killed");
  health.unresponsive();
  health.keepOpen();
  health.exited("crashed");
  quitting = true;
  health.exited("killed");
  health.unresponsive();
  quitting = false;
  health.dispose();
  health.exited("abnormal-exit");
  assert.deepEqual(events.map(event => event.code), [
    "renderer.bootstrap", "electron.renderer-hang", "electron.renderer-hang", "electron.renderer-oom", "electron.renderer-crash",
  ]);
});
