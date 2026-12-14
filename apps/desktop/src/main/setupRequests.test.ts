import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EngineError } from "@effort/client-ts";
import { setupRequests } from "./setupRequests.ts";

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
  }) as Parameters<typeof setupRequests>[0];
  const app = setupRequests(send, () => "request-1");
  app.useJournal(dir);
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const prepare = async () => ({ ...selection, expectedProject: "same-project" });
  const never = async (): Promise<never> => assert.fail("unexpected installed engine fallback");
  await assert.rejects(app.provision("effort.create", selection, prepare, never), /request-1/);
  assert.doesNotMatch(readFileSync(join(dir, "setup-requests.json"), "utf8"), /Fixture|project/);

  const restarted = setupRequests(send, () => assert.fail("must reuse the original request"));
  restarted.useJournal(dir);
  assert.deepEqual(await restarted.provision("effort.create", selection, never, never), effort);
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
  const app = setupRequests(send, () => "id-" + ++next);
  const never = async (): Promise<never> => assert.fail("unexpected installed engine fallback");
  await assert.rejects(app.note("Fixture", "Fixture", never), /id-1/);
  await app.note("Fixture", "Fixture", never);
  await app.note("Fixture", "Fixture", never);
  assert.deepEqual(seen, ["id-1", "id-1", "id-2"]);
});

test("a missing receipt reuses the original typed setup ID and checks the prepared project identity", async t => {
  const dir = mkdtempSync("/tmp/effort-desktop-setup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const effort = { host: "local", name: "Fixture", session: "Fixture", path: "/engine/Fixture.json" } as const;
  const writes: string[] = [];
  let first = true;
  const send = (async (op: string, params: { requestId: string; expectedProject?: string }) => {
    if (op === "provisioning.resume") return null;
    writes.push(params.requestId + " " + params.expectedProject);
    if (first) {
      first = false;
      throw new EngineError("operation_failed", "Busy before writing a receipt", { afterDispatch: true });
    }
    return { phase: "complete", operation: "effort.create", requestId: params.requestId, effort } as const;
  }) as Parameters<typeof setupRequests>[0];
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const original = async () => ({ ...selection, expectedProject: "original-project" });
  const changed = async () => ({ ...selection, expectedProject: "changed-project" });
  const never = async (): Promise<never> => assert.fail("unexpected installed engine fallback");
  const firstApp = setupRequests(send, () => "request-1");
  firstApp.useJournal(dir);
  await assert.rejects(firstApp.provision("effort.create", selection, original, never), /request-1/);

  const restarted = setupRequests(send, () => assert.fail("must reuse the original request"));
  restarted.useJournal(dir);
  await assert.rejects(restarted.provision("effort.create", selection, changed, never), /request-1/);
  assert.deepEqual(writes, ["request-1 original-project"]);
  assert.deepEqual(await restarted.provision("effort.create", selection, original, never), effort);
  assert.deepEqual(writes, ["request-1 original-project", "request-1 original-project"]);
});


test("an older owner recovers the same installed-engine provisioning receipt after a lost reply", async t => {
  const dir = mkdtempSync("/tmp/effort-desktop-setup-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const effort = { host: "local", name: "Fixture", session: "Fixture", path: "/engine/Fixture.json" } as const;
  const attempts: [string, string][] = [];
  const unsupported = (async (_op: string, _params: { requestId: string }, fallback: () => Promise<unknown>) => fallback()) as Parameters<typeof setupRequests>[0];
  const installed = async (op: string, { requestId }: { requestId: string }) => {
    attempts.push([op, requestId]);
    if (op === "effort.create") throw Error("the installed engine closed the response after committing");
    return { phase: "complete", operation: "effort.create", requestId, effort } as const;
  };
  const selection = { host: "local" as const, name: "Fixture", checkout: "/tmp/project" };
  const first = setupRequests(unsupported, () => "request-1");
  first.useJournal(dir);
  await assert.rejects(first.provision("effort.create", selection, async () => ({ ...selection, expectedProject: "project-key" }), installed), /request-1/);
  const restarted = setupRequests(unsupported, () => assert.fail("the request ID must be reused"));
  restarted.useJournal(dir);
  assert.deepEqual(await restarted.provision("effort.create", selection, async () => assert.fail("the receipt already exists"), installed), effort);
  assert.deepEqual(attempts, [["effort.create", "request-1"], ["provisioning.resume", "request-1"]]);
});
