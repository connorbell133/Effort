import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const [exe, resources, temp] = process.argv.slice(2);
const home = join(temp, "packaged-trace");
const token = "phc_synthetic_packaged_trace";
const received = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => {
    received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(200, { "Content-Type": "application/x-protobuf" }).end();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, "telemetry-consent.json"), JSON.stringify({
    diagnostics: true, usage: false, region: "local", origin: `http://127.0.0.1:${server.address().port}`,
  }), { mode: 0o600 });
  const { stdout } = await promisify(execFile)(exe, [join(resources, "bin/rex-effort"), "settings", "--global", "--json"], {
    cwd: join(resources, "app"), timeout: 5000,
    env: { ...process.env, HOME: temp, ELECTRON_RUN_AS_NODE: "1", REX_EFFORT_HOME: home,
      REX_EFFORT_STATE: join(home, "state"), REX_EFFORT_TRACE_FILE: "", REX_EFFORT_POSTHOG_PROJECT_TOKEN: token },
  });
  assert.ok(JSON.parse(stdout).length > 0);
  assert.equal(received.length, 1, "Packaged CLI must resolve the bundled OTLP dependencies and send one trace export");
  const [request] = received;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "/i/v1/traces");
  assert.equal(request.headers["content-type"], "application/x-protobuf");
  assert.equal(request.headers.authorization, `Bearer ${token}`);
  assert.ok(request.body.includes(Buffer.from("effort.cli.settings")));
  assert.ok(!request.body.includes(Buffer.from(token)));
  console.log("Packaged CLI sent a native OTLP trace to the loopback fixture.");
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
