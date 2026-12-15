import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addIncident, emptyIncidentPreview, INCIDENT_DAY_LIMIT, INCIDENT_GROUP_LIMIT, parseRendererIncident,
  type IncidentEvent, type RendererIncident,
} from "@effort/ui/incidents";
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
