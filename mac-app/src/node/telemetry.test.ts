import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));

test("CLI exit flushes local spans and preserves stdout, stderr and exit status when export fails", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-trace-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cli.jsonl");
  const run = (traceFile: string, args: string[]) => {
    const result = spawnSync(process.execPath, [entry, ...args], {
      env: { ...process.env, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_TRACE_FILE: traceFile },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  const args = ["settings", "--global", "--json"];
  const ok = run("", args);
  assert.equal(ok.status, 0);
  assert.ok(JSON.parse(ok.stdout).length > 0);
  assert.deepEqual(run(file, args), ok);
  assert.deepEqual(run(dir, args), ok); // an exporter attempting to write to a directory gets EISDIR

  const invalid = ["project-lead", "--not-a-real-private-option"];
  const error = run("", invalid);
  assert.equal(error.status, 1);
  assert.deepEqual(run(file, invalid), error);
  assert.deepEqual(run(dir, invalid), error);

  const trace = readFileSync(file, "utf8");
  assert.doesNotMatch(trace, /private/);
  const spans = trace.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(spans.map(span => [span.name, span.status, span.errorType]), [
    ["effort.cli.settings", 0, undefined],
    ["effort.cli.project-lead", 2, "operation_failed"],
  ]);
});

test("exporter exceptions and a stalled batch do not change command results or hold the CLI open", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-flush-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const telemetry = new URL("./telemetry.ts", import.meta.url).href;
  const cli = new URL("../engine/cli.ts", import.meta.url).href;
  for (const exporterBody of ['throw Error("export failed")', '/* callback never arrives */']) {
    const source = `
      import { initializeTelemetry } from ${JSON.stringify(telemetry)};
      import { main } from ${JSON.stringify(cli)};
      let exported = false;
      initializeTelemetry({ export() { exported = true; ${exporterBody} }, async shutdown() {} });
      const start = performance.now();
      await main(["settings", "--global", "--json"]);
      if (!exported || performance.now() - start > 1000) throw Error("CLI trace flush did not finish in time");
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      env: { ...process.env, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_TRACE_FILE: "" },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(result.stdout).length > 0);
  }
});

test("remote exporter failures preserve command stdout, stderr and status without disclosing errors", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-remote-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exportModule = new URL("./telemetryExport.ts", import.meta.url).href;
  const cli = new URL("../engine/cli.ts", import.meta.url).href;
  const source = `
    import { telemetryDeliveryStats } from ${JSON.stringify(exportModule)};
    import { main } from ${JSON.stringify(cli)};
    let attempts = 0;
    let event;
    globalThis.fetch = async (_url, request) => {
      attempts++;
      event = JSON.parse(request.body);
      throw Error('seeded export credential/path/argv');
    };
    await main(['settings', '--global', '--json']);
    const expected = Number(process.env.EFFORT_FIXTURE_EXPECTED_EXPORTS);
    if (attempts !== expected || telemetryDeliveryStats().usage.dropped.transport !== expected) throw Error('Unexpected export count');
    if (expected && (event.properties.command !== 'settings' || event.properties.outcome !== 'success')) throw Error('Unexpected command outcome');
  `;
  const run = (usage: boolean) => {
    writeFileSync(join(dir, "telemetry-consent.json"), JSON.stringify({ usage }), { mode: 0o600 });
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      env: {
        ...process.env, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_TRACE_FILE: "",
        REX_EFFORT_POSTHOG_PROJECT_TOKEN: "phc_synthetic_project_token", EFFORT_FIXTURE_EXPECTED_EXPORTS: usage ? "1" : "0",
      },
      encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const baseline = run(false);
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.deepEqual(run(true), baseline);
});
