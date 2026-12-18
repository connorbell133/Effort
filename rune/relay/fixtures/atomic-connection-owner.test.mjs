import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureOwner } from "./atomic-connection-owner.mjs";

const studio = "http://127.0.0.1:12331";
const spare = "http://127.0.0.1:12332";
const marker = () => `fixture-${randomUUID()}`;

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "rune-atomic-connections-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const owner = await fixtureOwner(directory);
  return { directory, owner };
}

function action(owner, fields) {
  return { version: 1, ownerId: owner.id, requestId: randomUUID(), ...fields };
}

function receipt(owner, request, overrides = {}) {
  return owner.lookup({ version: 1, ownerId: owner.id, requestId: request.requestId, ...overrides });
}

function containsNoMarkers(markers, ...outputs) {
  const text = JSON.stringify(outputs);
  for (const secret of markers) assert.equal(text.includes(secret), false);
}

test("competing clients merge disjoint edits and only one same-revision edit wins", async t => {
  const { owner } = await setup(t);
  const password = marker();
  const [first, second] = await Promise.all([
    owner.apply(action(owner, { kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: password } })),
    owner.apply(action(owner, { kind: "add", name: "spare", expectedRevision: 0, url: spare, credential: { kind: "keep" } })),
  ]);
  assert.equal(first.receipt.outcome, "committed");
  assert.equal(second.receipt.outcome, "committed");
  const edit = { kind: "edit", name: "studio", expectedRevision: 1, url: studio };
  const [forget, stale] = await Promise.all([
    owner.apply(action(owner, { ...edit, credential: { kind: "forget" } })),
    owner.apply(action(owner, { ...edit, url: spare, credential: { kind: "keep" } })),
  ]);
  assert.equal(forget.receipt.outcome, "committed");
  assert.equal(stale.receipt.outcome, "conflict");
  const rows = await owner.read();
  assert.deepEqual(rows, [
    { name: "studio", revision: 2, url: studio, passwordPresent: false },
    { name: "spare", revision: 1, url: spare, passwordPresent: false },
  ]);
  containsNoMarkers([password], first, second, forget, stale, rows);
});

test("tombstone revisions reject a delayed add or same-name edit after removal and re-add", async t => {
  const { owner } = await setup(t);
  const add = { kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "keep" } };
  await owner.apply(action(owner, add));
  await owner.apply(action(owner, { kind: "remove", name: "studio", expectedRevision: 1 }));
  assert.deepEqual(await owner.read(), [{ name: "studio", revision: 2, url: null, passwordPresent: false }]);
  const delayedAdd = await owner.apply(action(owner, add));
  assert.equal(delayedAdd.receipt.outcome, "conflict");
  await owner.apply(action(owner, { ...add, expectedRevision: 2 }));
  const delayedEdit = await owner.apply(action(owner, {
    ...add, kind: "edit", expectedRevision: 1,
  }));
  assert.equal(delayedEdit.receipt.outcome, "conflict");
  assert.equal((await owner.read())[0].revision, 3);
});

test("duplicate IDs return the first receipt and mismatched public intent is refused", async t => {
  const { directory, owner } = await setup(t);
  const firstPassword = marker();
  const secondPassword = marker();
  const request = action(owner, {
    kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: firstPassword },
  });
  const [first, duplicate] = await Promise.all([
    owner.apply(request),
    owner.apply({ ...request, credential: { kind: "change", value: secondPassword } }),
  ]);
  assert.deepEqual(first, duplicate);
  assert.deepEqual(await receipt(owner, request), first);
  const restarted = await fixtureOwner(directory);
  assert.deepEqual(await restarted.apply(request), first);
  const mismatch = await owner.apply({ ...request, url: spare });
  assert.deepEqual(mismatch, { status: "refused", reason: "request_id_reused" });
  const snapshot = await readFile(join(directory, "owner.json"), "utf8");
  assert.equal(snapshot.includes(firstPassword), true);
  assert.equal(snapshot.includes(secondPassword), false);
  assert.equal((await stat(join(directory, "owner.json"))).mode & 0o777, 0o600);
  containsNoMarkers([firstPassword, secondPassword], first, duplicate, mismatch, await owner.read());
});

test("receipt lookups distinguish wrong owner, unsupported version and unknown ID", async t => {
  const { owner } = await setup(t);
  const request = action(owner);
  assert.deepEqual(await receipt(owner, request), { status: "unknown" });
  assert.deepEqual(await receipt(owner, request, { ownerId: randomUUID() }), { status: "wrong_owner" });
  assert.deepEqual(await receipt(owner, request, { version: 2 }), { status: "unsupported_version" });
  const invalid = marker();
  const invalidRequest = await owner.apply(action(owner, {
    kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: invalid.slice(8) },
  }));
  assert.deepEqual(invalidRequest, { status: "refused", reason: "invalid_action" });
  containsNoMarkers([invalid, invalid.slice(8)], invalidRequest);
});

test("a fault before rename is known aborted and a lost reply after commit can be looked up", async t => {
  const { directory, owner } = await setup(t);
  const password = marker();
  const request = action(owner, {
    kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: password },
  });
  let phaseToFail = "before_rename";
  const faultingOwner = await fixtureOwner(directory, { async checkpoint(phase) {
    if (phase === phaseToFail) throw Error(password);
  } });
  const aborted = await faultingOwner.apply(request);
  assert.deepEqual(aborted, { status: "not_committed" });
  assert.deepEqual(await receipt(owner, request), { status: "unknown" });
  assert.deepEqual(await owner.read(), []);

  phaseToFail = "after_commit";
  const ambiguous = await faultingOwner.apply({ ...request, requestId: randomUUID() });
  assert.equal(ambiguous.status, "ambiguous");
  const restarted = await fixtureOwner(directory);
  const recovered = await receipt(restarted, ambiguous);
  assert.equal(recovered.receipt.outcome, "committed");
  assert.equal(recovered.receipt.revision, 1);
  await restarted.apply(action(restarted, {
    kind: "edit", name: "studio", expectedRevision: 1, url: spare, credential: { kind: "forget" },
  }));
  assert.deepEqual(await receipt(restarted, ambiguous), recovered);
  containsNoMarkers([password], aborted, ambiguous, recovered, await restarted.read());
});

test("readers see the old public row and no receipt while the replacement is staged", async t => {
  const { directory, owner } = await setup(t);
  const stage = Promise.withResolvers();
  const release = Promise.withResolvers();
  const password = marker();
  const request = action(owner, {
    kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: password },
  });
  const writer = await fixtureOwner(directory, { async checkpoint(phase) {
    if (phase === "before_rename") {
      stage.resolve();
      await release.promise;
    }
  } });
  const write = writer.apply(request);
  let result;
  try {
    await Promise.race([stage.promise, write.then(() => { throw Error("Write finished before the staging checkpoint"); })]);
    assert.deepEqual(await owner.read(), []);
    assert.deepEqual(await receipt(owner, request), { status: "unknown" });
  } finally {
    release.resolve();
    result = await write;
  }
  const rows = await owner.read();
  containsNoMarkers([password], result, rows);
  assert.deepEqual(await receipt(owner, request), result);
  assert.deepEqual(rows, [{ name: "studio", url: studio, revision: 1, passwordPresent: true }]);
});

const childProgram = `
  import { fixtureOwner } from ${JSON.stringify(new URL("./atomic-connection-owner.mjs", import.meta.url).href)};
  process.on("message", async ({ directory, phase, request }) => {
    const owner = await fixtureOwner(directory, { checkpoint(before) {
      if (before !== phase) return;
      process.send({ phase });
      return new Promise(() => {});
    } });
    process.send(await owner.apply(request));
  });
`;

for (const phase of ["before_rename", "after_commit"]) {
  test(`a killed fixture owner at ${phase} leaves one coherent snapshot and receipt state`, { timeout: 8_000 }, async t => {
    const { directory, owner } = await setup(t);
    const password = marker();
    const request = action(owner, {
      kind: "add", name: "studio", expectedRevision: 0, url: studio, credential: { kind: "change", value: password },
    });
    const child = spawn(process.execPath, ["--input-type=module", "-e", childProgram], {
      cwd: directory,
      env: { TMPDIR: tmpdir(), REX_EFFORT_HOME: directory },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const exited = once(child, "exit");
    t.after(() => child.kill("SIGKILL"));
    try {
      const atCheckpoint = once(child, "message", { signal: AbortSignal.timeout(5_000) });
      child.send({ directory, phase, request });
      const message = await Promise.race([
        atCheckpoint.then(([message]) => message),
        exited.then(() => { throw Error("Fixture owner exited before the checkpoint"); }),
      ]);
      assert.deepEqual(message, { phase });
    } finally {
      child.kill("SIGKILL");
      await exited;
    }

    const restarted = await fixtureOwner(directory);
    assert.equal(restarted.id, owner.id);
    const result = await receipt(restarted, request);
    const rows = await restarted.read();
    const committed = phase === "after_commit";
    assert.equal(result.status, committed ? "known" : "unknown");
    assert.equal(rows.length, committed ? 1 : 0);
    if (committed) {
      assert.equal(result.receipt.revision, rows[0].revision);
      assert.equal(rows[0].passwordPresent, true);
      assert.equal((await readFile(join(directory, "owner.json"), "utf8")).includes(password), true);
    }
    containsNoMarkers([password], result, rows);
  });
}
