import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const token = "phc_synthetic_trace_token";
const telemetry = new URL("./telemetry.ts", import.meta.url).href;
const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));

async function fixture(t: TestContext, respond: (res: ServerResponse, count: number) => void = res => res.end()) {
  const home = mkdtempSync(join(tmpdir(), "effort-otlp-trace-"));
  const path = join(home, "telemetry-consent.json");
  const requests: { request: IncomingMessage; body: Buffer }[] = [];
  const server = createServer((request, res) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ request, body: Buffer.concat(chunks) });
      res.setHeader("Content-Type", "application/x-protobuf");
      respond(res, requests.length);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: home, REX_EFFORT_TRACE_FILE: "",
    REX_EFFORT_POSTHOG_PROJECT_TOKEN: token, EFFORT_TEST_ORIGIN: origin, EFFORT_TEST_CONSENT: path };
  const consent = (diagnostics: boolean, destination = origin, usage = false) =>
    writeFileSync(path, JSON.stringify({ diagnostics, usage, region: "local", origin: destination }), { mode: 0o600 });
  const run = (source: string, extra = {}) => exec(process.execPath, ["--input-type=module", "-e", `
    import { traceOperation, flushTelemetry, operationTraceStats } from ${JSON.stringify(telemetry)};
    ${source}
  `], { env: { ...env, ...extra }, timeout: 6000 });
  return { home, origin, requests, consent, run, env };
}

type Field = { id: number; value: number | bigint | Buffer };

// Independently decode the wire fields from collector/trace/v1 and trace/v1 .proto schemas.
function fields(message: Buffer): Field[] {
  let offset = 0;
  const readVarint = () => {
    let value = 0n, shift = 0n;
    do {
      const byte = message.readUInt8(offset++);
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return Number(value);
      shift += 7n;
    } while (offset < message.length);
    throw Error("Truncated protobuf varint");
  };
  const values: Field[] = [];
  while (offset < message.length) {
    const tag = readVarint(), wire = tag & 7, id = tag >>> 3;
    if (wire === 0) values.push({ id, value: readVarint() });
    else if (wire === 1) { values.push({ id, value: message.readBigUInt64LE(offset) }); offset += 8; }
    else if (wire === 5) { values.push({ id, value: message.readUInt32LE(offset) }); offset += 4; }
    else {
      assert.equal(wire, 2);
      const size = readVarint();
      assert.ok(offset + size <= message.length);
      values.push({ id, value: message.subarray(offset, offset + size) });
      offset += size;
    }
  }
  return values;
}

const field = (message: Field[], id: number) => message.find(row => row.id === id)?.value;
const children = (message: Field[], id: number) => message.filter(row => row.id === id).map(row => fields(row.value as Buffer));

function decode(body: Buffer) {
  return children(fields(body), 1).flatMap(resourceSpans => {
    const [resource] = children(resourceSpans, 1);
    const attributes = children(resource!, 1);
    assert.equal(attributes.length, 1);
    assert.equal(String(field(attributes[0]!, 1)), "service.name");
    assert.equal(String(field(children(attributes[0]!, 2)[0]!, 1)), "effort");
    return children(resourceSpans, 2).flatMap(scopeSpans => {
      assert.deepEqual(children(scopeSpans, 1).map(scope => String(field(scope, 1))), ["effort.operations"]);
      return children(scopeSpans, 2).map(span => {
        assert.ok(span.every(row => [1, 2, 4, 5, 6, 7, 8, 15, 16].includes(row.id)));
        const [status] = children(span, 15);
        assert.deepEqual(status?.map(row => row.id), [3]);
        assert.ok((field(span, 7) as bigint) > 0n && (field(span, 8) as bigint) >= (field(span, 7) as bigint));
        const hex = (id: number) => (field(span, id) as Buffer)?.toString("hex");
        return { name: String(field(span, 5)), trace: hex(1), id: hex(2), parent: hex(4), kind: field(span, 6), status: field(status!, 3) };
      });
    });
  });
}

test("OTLP protobuf retains same-host client and engine parents across processes and projects only safe span fields", async t => {
  const f = await fixture(t);
  f.consent(true);
  const file = join(f.home, "local.jsonl");
  const traceId = "e1231231231231231231231231231231", arbitraryParent = "e234234234234234";
  const host = `
    import { traceOperation, flushTelemetry } from ${JSON.stringify(telemetry)};
    await traceOperation('host', 'screen', () => 'ok', process.env.FIXTURE_TRACEPARENT);
    await flushTelemetry();
  `;
  const result = await f.run(`
    import { execFile } from 'node:child_process';
    import { promisify } from 'node:util';
    import { createRequire } from 'node:module';
    const { trace, context } = createRequire(${JSON.stringify(telemetry)})('@opentelemetry/api');
    await traceOperation('ipc', 'capture', () => traceOperation('client', 'screen', async ({ traceparent }) => {
      if (!traceparent) throw Error('Missing trace context');
      const span = trace.getSpan(context.active());
      span.setAttribute('repository', 'repo-PRIVATE');
      span.addEvent('PRIVATE terminal text');
      span.setStatus({ code: 2, message: 'PRIVATE stack trace and token' });
      return promisify(execFile)(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(host)}], {
        timeout: 5000, env: { ...process.env, FIXTURE_TRACEPARENT: traceparent },
      });
    }));
    await traceOperation('host', 'screen', () => { throw Error('PRIVATE task'); },
      ${JSON.stringify(`00-${traceId}-${arbitraryParent}-01`)}).catch(() => {});
    await traceOperation('cli', 'PRIVATE project', () => {});
    trace.getTracer('PRIVATE third party').startSpan('effort.cli.settings').end();
    await flushTelemetry();
    console.log(JSON.stringify(operationTraceStats()));
  `, { REX_EFFORT_TRACE_FILE: file });
  assert.equal(JSON.parse(result.stdout).sent, 3);
  assert.equal(statSync(join(f.home, "telemetry-publisher.key")).mode & 0o777, 0o600);
  assert.equal(f.requests.length, 2);
  for (const { request, body } of f.requests) {
    assert.equal(request.url, "/i/v1/traces");
    assert.equal(request.method, "POST");
    assert.equal(request.headers["content-type"], "application/x-protobuf");
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    assert.doesNotMatch(body.toString(), /PRIVATE|phc_synthetic/);
    assert.ok(!body.includes(Buffer.from(traceId, "hex")) && !body.includes(Buffer.from(arbitraryParent, "hex")));
  }
  const spans = f.requests.flatMap(row => decode(row.body));
  assert.equal(spans.length, 4);
  const find = (name: string, status: number) => spans.find(span => span.name === name && span.status === status)!;
  const ipc = find("effort.ipc.capture", 1), client = find("effort.client.screen", 2), hostSpan = find("effort.host.screen", 1);
  const unrelated = find("effort.host.screen", 2);
  assert.equal(ipc.trace, client.trace);
  assert.equal(hostSpan.trace, client.trace);
  assert.equal(hostSpan.parent, client.id);
  assert.equal(client.parent, ipc.id);
  assert.equal(ipc.kind, 2);
  assert.equal(client.kind, 3);
  assert.equal(hostSpan.kind, 2);
  assert.notEqual(unrelated.trace, ipc.trace);
  assert.ok(spans.every(span => /^[a-f0-9]{32}$/.test(span.trace!) && /^[a-f0-9]{16}$/.test(span.id!)));
  const local = readFileSync(file, "utf8").trim().split("\n").map(row => JSON.parse(row));
  assert.ok(local.some(span => span.traceId === traceId && span.parentSpanId === arbitraryParent));
  assert.notEqual(local.find(span => span.name === client.name).spanId, client.id);
});

test("traces require valid diagnostics consent and preserve real CLI output and errors", async t => {
  const f = await fixture(t);
  const run = async (args: string[]) => {
    try { const { stdout, stderr } = await exec(process.execPath, [entry, ...args], { env: f.env, timeout: 6000 });
      return { stdout, stderr, status: 0 }; }
    catch (error) {
      const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: unknown };
      return { stdout, stderr, status: code };
    }
  };
  const args = ["settings", "--global", "--json"];
  const invalid = ["project-lead", "--PRIVATE-invalid"];
  const failureArgs = ["-e", "Fixture", "project-lead", "--repo", join(f.home, "private-checkout"), "--provider"];
  const normal = await run(args), failure = await run(failureArgs);
  assert.equal(normal.status, 0);
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Choose either --repo or -e/);
  f.consent(false, f.origin, true);
  await f.run("await traceOperation('cli', 'settings', () => {}); await flushTelemetry();");
  f.consent(true, f.origin + "/path");
  assert.deepEqual(await run(args), normal);
  assert.equal(f.requests.length, 0);
  f.consent(true);
  await f.run("await traceOperation('cli', 'settings', () => {}); await flushTelemetry();", {
    REX_EFFORT_POSTHOG_PROJECT_TOKEN: "invalid-synthetic-token",
  });
  assert.equal(f.requests.length, 0);
  const parseError = await run(invalid);
  assert.equal(parseError.status, 1);
  assert.match(parseError.stderr, /unknown option/);
  assert.equal(f.requests.length, 0, "public parse failures never start the private engine");
  assert.deepEqual(await run(args), normal);
  assert.deepEqual(await run(failureArgs), failure);
  assert.deepEqual(f.requests.flatMap(row => decode(row.body)).map(span => [span.name, span.status]), [
    ["effort.cli.settings", 1], ["effort.cli.project-lead", 2],
  ]);
});

test("trace delivery bounds overflow, honors protobuf partial rejection, and aborts when diagnostics is revoked", async t => {
  let confirmAbort = () => {};
  const aborted = new Promise<void>(resolve => { confirmAbort = resolve; });
  const f = await fixture(t, (res, count) => {
    if (count <= 4) {
      // ExportTraceServiceResponse {partial_success: {rejected_spans: 1}}.
      res.end(Buffer.from([0x0a, 0x02, 0x08, 0x01]));
      return;
    }
    f.consent(false);
    res.on("close", () => confirmAbort());
  });
  f.consent(true);
  const result = await f.run(`
    const { setTimeout: delay } = await import('node:timers/promises');
    for (let i = 0; i < 66; i++) await traceOperation('cli', 'settings', () => {});
    const until = performance.now() + 2000;
    while (operationTraceStats().pending && performance.now() < until) await delay(10);
    console.log(JSON.stringify(operationTraceStats()));
    for (let i = 0; i < 20; i++) await traceOperation('cli', 'settings', () => {});
    await delay(130);
    await flushTelemetry();
    console.log(JSON.stringify(operationTraceStats()));
  `);
  const [first, second] = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(first.sent, 60);
  assert.equal(first.pending, 0);
  assert.equal(first.dropped.overflow, 2);
  assert.equal(first.dropped.rejected, 4);
  assert.equal(second.dropped.revoked, 20);
  assert.equal(second.pending, 0);
  assert.equal(f.requests.length, 5);
  await Promise.race([aborted, new Promise((_resolve, reject) => setTimeout(() => reject(Error("Expected request abort")), 1000).unref())]);
});
