import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { desktopConfig } from "./desktopConfig.ts";

test("desktop config refuses operations and parameters outside the local helper's scope", async () => {
  const run = (op: string, params: object) => desktopConfig([op, JSON.stringify(params)]);
  assert.deepEqual(await run("portfolio", {}), { ok: false, code: "invalid_request", message: "Expected a supported desktop config operation." });
  assert.deepEqual(await run("prompt.write", { effort: "fixture", name: "../outside.md", text: "body" }),
    { ok: false, code: "invalid_request", message: "Invalid engine operation parameters" });
});

test("the supplied engine handles config, prompts and idempotent notes without invoking the CLI", async t => {
  const home = await mkdtemp(join(tmpdir(), "effort-desktop-config-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const settings = join(home, "config");
  const state = join(home, "state");
  await mkdir(join(settings, "efforts"), { recursive: true });
  await writeFile(join(settings, "efforts", "fixture.json"), JSON.stringify({ session: "Fixture" }));
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const call = async (mode: string, op: string, params: object) => {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, mode, op, JSON.stringify(params)], {
      env: { ...process.env, HOME: home, PATH: home, REX_EFFORT_HOME: settings, REX_EFFORT_STATE: state }, timeout: 10_000,
    });
    return JSON.parse(stdout);
  };
  const write = (op: string, params: object) => call("desktop-config", op, params);
  const read = (op: string, params: object) => call("desktop-read", op, params);
  const effort = "fixture";
  assert.deepEqual(await write("settings.set", { scope: { kind: "global" }, key: "burst.agents.claude.cmd", value: "claude --custom" }),
    { ok: true, result: null });
  assert.equal(JSON.parse(await readFile(join(settings, "burst.json"), "utf8")).agents.claude.cmd, "claude --custom");
  const rows = await read("settings.global", {});
  assert.equal(rows.find((r: { key: string }) => r.key === "burst.agents.claude.cmd")?.value, "claude --custom");

  const prompt = { effort, name: "custom.md" };
  const written = await write("prompt.write", { ...prompt, text: "-literal\n" });
  assert.equal(written.ok, true);
  assert.equal(await readFile(join(settings, "prompts", prompt.name), "utf8"), "-literal\n");
  assert.equal((await read("prompt.read", prompt)).text, "-literal");

  const append = { effort, requestId: "same-note", text: "Just one note" };
  const saved = await write("notes.append", append);
  assert.equal(saved.ok, true);
  assert.deepEqual(await write("notes.append", append), saved);
  assert.deepEqual(await read("notes", { effort }), saved.result);
});
