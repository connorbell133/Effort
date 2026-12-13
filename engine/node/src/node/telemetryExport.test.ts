import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { readTelemetryConsent } from "./telemetryConsent.ts";
import { TelemetryDelivery, telemetryAuthorization } from "./telemetryExport.ts";

const token = "phc_synthetic_project_token";

function consentFixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "effort-telemetry-consent-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "telemetry-consent.json");
  const set = (value: unknown) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  return { dir, path, set };
}

async function fixtureServer(t: test.TestContext, handle: (req: IncomingMessage, res: ServerResponse, body: any) => void) {
  const server = createServer((req, res) => {
    let received = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { received += chunk; });
    req.on("end", () => handle(req, res, received ? JSON.parse(received) : null));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("consent needs explicit true in an owner-controlled regular file", t => {
  const f = consentFixture(t);
  const denied = { diagnostics: false, usage: false, region: "us" };
  assert.deepEqual(readTelemetryConsent(f.path), denied);
  writeFileSync(join(f.dir, "burst.json"), '{"telemetry":{"diagnostics":true,"usage":true}}');
  assert.deepEqual(readTelemetryConsent(f.path), denied);
  f.set({ diagnostics: true, usage: "true", region: "eu" });
  assert.deepEqual(readTelemetryConsent(f.path), { diagnostics: true, usage: false, region: "eu" });
  chmodSync(f.path, 0o666);
  assert.deepEqual(readTelemetryConsent(f.path), denied);
  unlinkSync(f.path);
  symlinkSync(join(f.dir, "burst.json"), f.path);
  assert.deepEqual(readTelemetryConsent(f.path), denied);
  unlinkSync(f.path);
  f.set({ diagnostics: true, region: "https://example.invalid" });
  assert.deepEqual(readTelemetryConsent(f.path), denied);
  writeFileSync(f.path, "{bad");
  assert.deepEqual(readTelemetryConsent(f.path), denied);
});

test("owner-granted loopback PostHog sends the same supported signals through the production destination policy", async t => {
  const f = consentFixture(t);
  const requests: { path: string | undefined; authorization: string | undefined }[] = [];
  const origin = await fixtureServer(t, (req, res) => {
    requests.push({ path: req.url, authorization: req.headers.authorization });
    res.end(req.url === "/i/v0/e/" ? '{"status":1}' : "{}");
  });
  const overrides = { REX_EFFORT_HOME: f.dir, REX_EFFORT_POSTHOG_PROJECT_TOKEN: token };
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const exporter = new TelemetryDelivery();
  f.set({ usage: true, region: "local", origin });
  assert.deepEqual(telemetryAuthorization("usage"), { origin, token });
  exporter.usage("burst", "success");
  exporter.diagnostic("renderer_gone");
  await exporter.flush(500);
  assert.deepEqual(requests, [{ path: "/i/v0/e/", authorization: undefined }]);

  f.set({ diagnostics: true, region: "local", origin });
  exporter.usage("burst", "success");
  exporter.diagnostic("renderer_gone");
  await exporter.flush(500);
  assert.deepEqual(requests.at(-1), { path: "/i/v1/logs", authorization: "Bearer " + token });
  assert.equal(requests.length, 2);

  for (const invalid of ["https://example.invalid", "http://user@127.0.0.1:8000", origin + "/path", origin + "?key=value"]) {
    f.set({ usage: true, diagnostics: true, region: "local", origin: invalid });
    assert.equal(telemetryAuthorization("usage"), "no_consent");
    assert.equal(telemetryAuthorization("diagnostics"), "no_consent");
  }
  f.set({ usage: true, origin });
  assert.equal(telemetryAuthorization("usage"), "no_consent");
  f.set({ usage: true, region: "local", origin: "http://[::1]:8000" });
  assert.deepEqual(telemetryAuthorization("usage"), { origin: "http://[::1]:8000", token });
});

test("only opted-in signal payloads use documented ingest routes and can be queried in the fake project", async t => {
  const f = consentFixture(t);
  const requests: { url: string; auth?: string; body: any }[] = [];
  const origin = await fixtureServer(t, (req, res, body) => {
    switch (req.url) {
      case "/i/v1/logs":
        assert.equal(req.method, "POST");
        assert.equal(req.headers["content-type"], "application/json");
        requests.push({ url: req.url, auth: req.headers.authorization, body });
        res.end("{}");
        break;
      case "/i/v0/e/":
        assert.equal(req.method, "POST");
        requests.push({ url: req.url, auth: req.headers.authorization, body });
        res.end('{"status":1}');
        break;
      case "/api/projects/7/logs/":
        assert.equal(req.method, "GET");
        res.end(JSON.stringify(requests.filter(row => row.url === "/i/v1/logs").flatMap(row => row.body.resourceLogs)));
        break;
      case "/api/projects/7/query/":
        assert.equal(req.method, "POST");
        assert.equal(body.query.kind, "HogQLQuery");
        res.end(JSON.stringify(requests.filter(row => row.url === "/i/v0/e/").map(row => row.body.event)));
        break;
      default:
        res.writeHead(404).end();
    }
  });
  const exportable = new TelemetryDelivery({
    authorize: channel => readTelemetryConsent(f.path)[channel] ? { origin, token } : "no_consent",
  });
  const seed = "SECRET_repo/nonce TASK_TEXT token=abc raw stack at /private/transcript";
  exportable.diagnostic("renderer_error");
  exportable.usage("burst", "success");
  await exportable.flush(500);
  assert.equal(requests.length, 0);

  f.set({ diagnostics: true });
  exportable.diagnostic("renderer_error");
  exportable.diagnostic(seed);
  exportable.usage("burst", "success");
  await exportable.flush(500);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.auth, "Bearer " + token);
  const logs = await (await fetch(origin + "/api/projects/7/logs/")).json() as any[];
  const resource = logs[0];
  assert.deepEqual(resource.resource.attributes, [{ key: "service.name", value: { stringValue: "effort" } }]);
  const [row] = resource.scopeLogs[0].logRecords;
  assert.deepEqual(Object.keys(row).sort(), ["attributes", "body", "severityNumber", "timeUnixNano"]);
  assert.deepEqual(row.attributes, [{ key: "incident.kind", value: { stringValue: "renderer_error" } }]);

  f.set({ usage: true });
  exportable.diagnostic("renderer_gone");
  exportable.usage(seed, "failure");
  exportable.usage("burst", seed);
  exportable.usage("burst", "failure");
  await exportable.flush(500);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.auth, undefined);
  const event = requests[1]?.body;
  assert.equal(event.api_key, token);
  assert.deepEqual(event.properties, { command: "burst", outcome: "failure", $process_person_profile: false, $geoip_disable: true });
  assert.match(event.distinct_id, /^[0-9a-f-]{36}$/);
  assert.equal(JSON.stringify(requests).includes(seed), false);
  const query = await fetch(origin + "/api/projects/7/query/", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: "select event from events where event = 'effort_command_outcome'" } }),
  });
  assert.deepEqual(await query.json(), ["effort_command_outcome"]);
  assert.equal(exportable.stats().diagnostics.sent, 1);
  assert.equal(exportable.stats().usage.sent, 1);
});

test("consent removal aborts an active request, clears its queue and leaves the other signal eligible", async t => {
  const f = consentFixture(t);
  let received = 0;
  let closeRequest!: () => void;
  let gotDiagnostics!: () => void;
  const closed = new Promise<void>(resolve => { closeRequest = resolve; });
  const arrived = new Promise<void>(resolve => { gotDiagnostics = resolve; });
  const origin = await fixtureServer(t, (req, res) => {
    if (req.url === "/i/v1/logs") {
      received++;
      res.on("close", closeRequest);
      gotDiagnostics();
    } else res.end('{"status":1}');
  });
  f.set({ diagnostics: true, usage: true });
  const exportable = new TelemetryDelivery({
    authorize: channel => readTelemetryConsent(f.path)[channel] ? { origin, token } : "no_consent",
    maxPending: 2, requestMs: 3000, consentCheckMs: 10,
  });
  exportable.diagnostic("renderer_gone");
  exportable.diagnostic("main_failure");
  exportable.diagnostic("renderer_error");
  assert.equal(exportable.stats().diagnostics.pending, 2);
  assert.equal(exportable.stats().diagnostics.dropped.overflow, 1);
  await arrived;
  f.set({ usage: true });
  exportable.usage("done", "success");
  await closed;
  await exportable.flush(500);
  const { diagnostics, usage } = exportable.stats();
  assert.equal(received, 1);
  assert.equal(diagnostics.pending, 0);
  assert.equal(diagnostics.sent, 0);
  assert.equal(diagnostics.dropped.revoked, 2);
  assert.equal(usage.sent, 1);
});

test("rejected, partial, stalled and offline exporter responses stay bounded and are counted without retries", async t => {
  let pushes = 0;
  const origin = await fixtureServer(t, (req, res) => {
    pushes++;
    if (req.url === "/i/v0/e/") res.writeHead(503).end("service offline");
    else if (pushes <= 2) res.end('{"partialSuccess":{"rejectedLogRecords":"1"}}');
  });
  const exportable = new TelemetryDelivery({ authorize: () => ({ origin, token }), requestMs: 120 });
  exportable.usage("pr", "unknown");
  exportable.diagnostic("renderer_error");
  await exportable.flush(500);
  assert.equal(exportable.stats().usage.dropped.rejected, 1);
  assert.equal(exportable.stats().diagnostics.dropped.rejected, 1);

  exportable.diagnostic("renderer_gone");
  await exportable.flush(500);
  assert.equal(exportable.stats().diagnostics.dropped.timeout, 1);
  assert.equal(pushes, 3);

  const offline = createServer();
  offline.listen(0, "127.0.0.1");
  await once(offline, "listening");
  const port = (offline.address() as AddressInfo).port;
  await new Promise<void>(resolve => offline.close(() => resolve()));
  const refusing = new TelemetryDelivery({ authorize: () => ({ origin: `http://127.0.0.1:${port}`, token }), requestMs: 200 });
  refusing.usage("wait", "cancelled");
  await refusing.flush(500);
  assert.equal(refusing.stats().usage.dropped.transport, 1);
  await delay(20);
  assert.equal(refusing.stats().usage.pending, 0);
  assert.equal(pushes, 3);
});

test("oversized or invalid acknowledgements drop the event, and redirects never forward credentials", async t => {
  let gotRedirect = false;
  let next = 0;
  const origin = await fixtureServer(t, (req, res) => {
    if (req.url === "/redirect") {
      gotRedirect = true;
      res.end("{}");
      return;
    }
    if (next++ === 0) res.end("{" + "x".repeat(9000));
    else if (next === 2) res.end("not json");
    else res.writeHead(307, { Location: "/redirect" }).end();
  });
  const exportable = new TelemetryDelivery({ authorize: () => ({ origin, token }) });
  exportable.diagnostic("main_failure");
  exportable.diagnostic("renderer_gone");
  exportable.diagnostic("renderer_error");
  await exportable.flush(500);
  assert.equal(exportable.stats().diagnostics.dropped.transport, 3);
  assert.equal(gotRedirect, false);
});
