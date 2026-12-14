import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { desktopRead } from "./desktopReads.ts";

test("desktop compatibility reads only accept scoped, validated read operations", async () => {
  await assert.rejects(desktopRead(["portfolio", "{}"]), /Expected an archived screen or project lead binding read/);
  await assert.rejects(desktopRead(["archived.screen", JSON.stringify({ block: "block:b", path: "/tmp/screen" })]),
    /Invalid engine operation parameters/);
  await assert.rejects(desktopRead(["project.lead.binding", JSON.stringify({ host: "remote", effort: "fixture", block: "block:b", project: "project" })]),
    /Invalid engine operation parameters/);
});

test("desktop compatibility reads archived scrollback from the supplied engine without Rex", async t => {
  const dir = await mkdtemp(join(tmpdir(), "effort-desktop-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const effort = join(dir, "fixture");
  await mkdir(effort);
  const path = join(effort, "scrollback.txt");
  const captured = Array.from({ length: 405 }, (_, n) => `line ${n}`);
  await writeFile(path, captured.join("\n"));
  await writeFile(join(effort, "state.json"), JSON.stringify({ archived: { "block:archived": { screen: path } } }));
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const read = async (block: string) => {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, "desktop-read", "archived.screen", JSON.stringify({ block })], {
      env: { ...process.env, HOME: dir, PATH: dir, REX_EFFORT_STATE: dir }, timeout: 12_000,
    });
    return JSON.parse(stdout);
  };
  assert.equal(await read("block:archived"), captured.slice(-400).join("\n"));
  assert.equal(await read("block:active"), null);
});
