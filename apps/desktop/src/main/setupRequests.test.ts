import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EngineError } from "@effort/client-ts";
import { setupRequests } from "./setupRequests.ts";

const never = async (): Promise<never> => assert.fail("unexpected request or preparation");
const hash = (operation: string, params: object) => createHash("sha256")
  .update(JSON.stringify([operation, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");

test("desktop setup recovers a lost provisioning reply after a client restart", async t => {
  const dir = mkdtempSync("/tmp/effort-desktop-setup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const effort = { host: "local", name: "Fixture", session: "Fixture", path: "/engine/Fixture.json" } as const;
  const attempts: string[] = [];
  const ids: string[] = [];
  const send = (async (op: string, params: { requestId: string }) => {
    attempts.push(op);
    ids.push(params.requestId);
    if (op === "effort.create") throw new EngineError("disconnected_after_dispatch", "lost");
    return { phase: "complete", operation: "effort.create", requestId: params.requestId, effort } as const;
  }) as Parameters<typeof setupRequests>[1];
  const app = setupRequests(never, send, undefined, () => "request-1");
  app.useJournal(dir);
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const prepare = async () => ({ ...selection, expectedProject: "same-project" });
  await assert.rejects(app.provision("effort.create", selection, prepare), /request-1/);
  assert.equal(readFileSync(join(dir, "setup-requests.json"), "utf8"), JSON.stringify({
    [hash("effort.create", selection)]: { id: "request-1", payload: hash("effort.create", await prepare()) },
  }));

  const restarted = setupRequests(never, send, undefined, () => assert.fail("must reuse the original request"));
  restarted.useJournal(dir);
  assert.deepEqual(await restarted.provision("effort.create", selection, never), effort);
  assert.deepEqual(attempts, ["effort.create", "provisioning.resume"]);
  assert.deepEqual(ids, ["request-1", "request-1"]);
  assert.equal(readFileSync(join(dir, "setup-requests.json"), "utf8"), "{}");
});

test("desktop retains the note ID across a lost reply and still permits intentionally repeating a confirmed note", async () => {
  let next = 0;
  const seen: string[] = [];
  const send = (async (_op: string, params: { requestId: string }) => {
    seen.push(params.requestId);
    if (seen.length === 1) throw new EngineError("timeout_after_dispatch", "lost");
    return [{ n: 1, at: null, text: "Fixture" }];
  }) as Parameters<typeof setupRequests>[0];
  const app = setupRequests(send, never, undefined, () => "id-" + ++next);
  await assert.rejects(app.note("Fixture", "Fixture", never), /id-1/);
  await app.note("Fixture", "Fixture", never);
  await app.note("Fixture", "Fixture", never);
  assert.deepEqual(seen, ["id-1", "id-1", "id-2"]);
});

test("the existing Desktop setup journal resumes the exact original intent without redispatch", async t => {
  const dir = mkdtempSync("/tmp/effort-desktop-setup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const prepared = { ...selection, expectedProject: "original-project" };
  const journal = join(dir, "setup-requests.json");
  const entry = JSON.stringify({ [hash("effort.create", selection)]: { id: "request-1", payload: hash("effort.create", prepared) } });
  writeFileSync(journal, entry);
  const send = (async (op: string, params: { requestId: string }) => {
    assert.equal(op, "provisioning.resume");
    assert.deepEqual(params, { requestId: "request-1" });
    return null;
  }) as Parameters<typeof setupRequests>[1];
  const restarted = setupRequests(never, send, undefined, () => assert.fail("must reuse the original request"));
  restarted.useJournal(dir);
  await assert.rejects(restarted.provision("effort.create", selection, never), /request-1/);
  assert.equal(readFileSync(journal, "utf8"), entry);
});

test("an older owner recovers the same installed-engine provisioning receipt after a lost reply", async t => {
  const dir = mkdtempSync("/tmp/effort-desktop-setup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const effort = { host: "local", name: "Fixture", session: "Fixture", path: "/engine/Fixture.json" } as const;
  const attempts: [string, string][] = [];
  const unsupported = async (): Promise<never> => { throw new EngineError("unsupported_operation", "Unsupported operation", { ownerImplementation: null }); };
  const installed = async (op: string, { requestId }: { requestId: string }) => {
    attempts.push([op, requestId]);
    if (op === "effort.create") throw Error("the installed engine closed the response after committing");
    return { phase: "complete", operation: "effort.create", requestId, effort } as const;
  };
  const compatibility = installed as Parameters<typeof setupRequests>[2];
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const first = setupRequests(never, unsupported, compatibility, () => "request-1");
  first.useJournal(dir);
  await assert.rejects(first.provision("effort.create", selection, async () => ({ ...selection, expectedProject: "project-key" })), /request-1/);
  const restarted = setupRequests(never, unsupported, compatibility, () => assert.fail("the request ID must be reused"));
  restarted.useJournal(dir);
  assert.deepEqual(await restarted.provision("effort.create", selection, async () => assert.fail("the receipt already exists")), effort);
  assert.deepEqual(attempts, [["effort.create", "request-1"], ["provisioning.resume", "request-1"]]);
});
