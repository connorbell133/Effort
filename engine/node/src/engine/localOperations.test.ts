import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);
const program = `
  import { validateEngineRequest } from ${JSON.stringify(new URL("../shared/engineProtocol.ts", import.meta.url).href)};
  import { runWorkflowOperation } from ${JSON.stringify(new URL("./localOperations.ts", import.meta.url).href)};
  const request = validateEngineRequest(JSON.parse(process.argv[1]));
  console.log(JSON.stringify(await runWorkflowOperation(request.op, request.params)));
`;

test("the owner saves host routes and reports diagnosis without Rex", async t => {
  const home = mkdtempSync(join(tmpdir(), "effort-local-ops-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "efforts"));
  writeFileSync(join(home, "efforts", "Fixture.json"), JSON.stringify({ session: "Fixture" }));
  // PATH holds no Rex, so the diagnosis falls back to settings problems.
  const env = { ...process.env, HOME: home, PATH: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") };
  const request = async (op: string, params: object) => {
    const input = JSON.stringify({ version: 1, id: 1, op, params });
    const { stdout } = await execute(process.execPath, ["--input-type=module", "-e", program, input], { env });
    return JSON.parse(stdout);
  };

  const routes = [{ name: "studio", url: "https://studio.example.ts.net" }];
  assert.deepEqual(await request("hosts.routes.set", { routes }), { ok: true });
  assert.deepEqual(JSON.parse(readFileSync(join(home, "burst.json"), "utf8")).hosts, { studio: "https://studio.example.ts.net" });
  assert.deepEqual(await request("hosts.routes.set", { routes }), { ok: true }, "a repeat leaves the same list");
  await assert.rejects(request("hosts.routes.set", { routes: [{ name: "lan", url: "http://192.168.1.5:5199" }] }), /Invalid desktop connection URL/);
  await assert.rejects(request("hosts.routes.set", { routes: [...routes, routes[0]] }), /Invalid engine operation parameters/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "burst.json"), "utf8")).hosts, { studio: "https://studio.example.ts.net" });

  const diagnosis = await request("effort.diagnosis", { effort: "Fixture" });
  assert.equal(diagnosis.session, "Fixture");
  assert.ok(diagnosis.problems.includes("Rex session status is unavailable."));
  await assert.rejects(request("effort.diagnosis", { effort: "Missing" }), /Select a configured effort/);
});
