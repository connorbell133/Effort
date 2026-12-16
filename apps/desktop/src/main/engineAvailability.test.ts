import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { EngineError } from "@effort/client-ts";
import { httpHandlers } from "@effort/gateway";
import { ENGINE_START_GRACE_MS, watchEngine, type EngineAvailability, type EngineLink } from "@effort/gateway/node";
import { type Handlers, PENDING, serveBridge } from "./http.ts";

/** A link whose state the test sets, and a clock it moves (EFT-277). */
function fakeLink(t: TestContext, initial: EngineLink) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let state = initial;
  const listeners = new Set<(link: EngineLink) => void>();
  let settled = 0;
  const watch = watchEngine({
    link: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    settled: () => { settled++; },
  });
  t.after(() => watch.stop());
  return {
    watch,
    settled: () => settled,
    set(next: EngineLink) { state = next; listeners.forEach(listener => listener(next)); },
    tick: (ms: number) => t.mock.timers.tick(ms),
  };
}

test("an engine that is not there counts as starting for the grace, then as stopped, and browsers are told (EFT-277)", t => {
  const link = fakeLink(t, "disconnected");
  assert.equal(link.watch.availability(), "starting");
  link.tick(ENGINE_START_GRACE_MS - 1);
  assert.equal(link.watch.availability(), "starting");
  assert.equal(link.settled(), 0);
  link.tick(1);
  assert.equal(link.watch.availability(), "stopped");
  assert.equal(link.settled(), 1, "the change event that makes waiting screens read again");

  // An engine without Rex is named as such, and the change is announced at once: the grace is over.
  link.set("rex-down");
  assert.equal(link.watch.availability(), "rex-down");
  assert.equal(link.settled(), 2);

  link.set("ready");
  assert.equal(link.watch.availability(), "ready");
});

test("an engine that comes back within the grace is never reported stopped; a later loss starts a new grace", t => {
  const link = fakeLink(t, "ready");
  assert.equal(link.watch.availability(), "ready");
  link.set("disconnected"); // the desktop restarts its engine within a second
  assert.equal(link.watch.availability(), "starting");
  link.tick(800);
  link.set("ready");
  link.tick(ENGINE_START_GRACE_MS * 2);
  assert.equal(link.settled(), 0);
  assert.equal(link.watch.availability(), "ready");

  link.set("disconnected");
  link.tick(ENGINE_START_GRACE_MS - 1);
  assert.equal(link.watch.availability(), "starting");
  link.tick(1);
  assert.equal(link.watch.availability(), "stopped");
  assert.equal(link.settled(), 1);
});

async function bridge(t: TestContext, handlers: Handlers) {
  const server = serveBridge(handlers, () => () => {});
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method: string, ...args: unknown[]) => {
    const res = await fetch(`${url}/bridge/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    return { status: res.status, body: await res.json() };
  };
}

const refused = () => Promise.reject(new EngineError("unavailable_before_dispatch", "Engine unavailable"));

test("with the engine stopped, reads and actions answer 503 with the cause instead of 202 or a bare 500 (EFT-277, EFT-278)", async t => {
  let availability: EngineAvailability = "starting";
  let remote: unknown = PENDING;
  const post = await bridge(t, httpHandlers({
    setupStatus: async () => ({}), portfolio: refused, board: refused,
    openProjectLead: refused,
    projectProvider: () => Promise.reject(new EngineError("unavailable_before_dispatch", "Effort could not start its engine: the lock is held by pid 42.")),
    profiles: () => Promise.reject(new Error("profiles exploded")),
  } as unknown as Parameters<typeof httpHandlers>[0], {
    ready: () => false, availability: () => availability,
    offlineReads: { portfolio: () => remote, board: () => PENDING },
  }));

  // Starting: the read waits (202) and a change event follows, as before.
  assert.equal((await post("board", "Demo")).status, 202);
  assert.equal((await post("portfolio")).status, 202);
  assert.deepEqual(await post("openProjectLead", "Demo", "local"), {
    status: 503, body: { code: "engine_starting", error: "The Effort engine on this host is starting. Try again in a moment." },
  });

  availability = "stopped";
  const stopped = await post("board", "Demo");
  assert.equal(stopped.status, 503);
  assert.equal(stopped.body.code, "engine_stopped");
  assert.match(stopped.body.error, /engine on this host is not running/);
  assert.deepEqual(await post("portfolio"), stopped);
  assert.deepEqual(await post("openProjectLead", "Demo", "local"), stopped, "the Team Lead names the same cause");
  // A more specific reason from the client is kept, under the same code.
  assert.deepEqual(await post("projectProvider", "Demo"), {
    status: 503, body: { code: "engine_stopped", error: "Effort could not start its engine: the lock is held by pid 42." },
  });
  // Other failures are not renamed.
  assert.deepEqual(await post("profiles", "Demo"), { status: 500, body: { error: "profiles exploded" } });
  // Other hosts' efforts still list while this host's engine is away.
  remote = [{ name: "Demo@studio" }];
  assert.deepEqual(await post("portfolio"), { status: 200, body: [{ name: "Demo@studio" }] });

  availability = "rex-down";
  const rexDown = await post("board", "Demo");
  assert.equal(rexDown.status, 503);
  assert.equal(rexDown.body.code, "rex_unavailable");
  assert.match(rexDown.body.error, /can't reach Rex/);
});

test("a bridge that does not say why the engine is away keeps waiting, as before", async t => {
  const post = await bridge(t, httpHandlers({ setupStatus: async () => ({}), portfolio: refused, board: refused } as unknown as Parameters<typeof httpHandlers>[0], { ready: () => false }));
  assert.equal((await post("board", "Demo")).status, 202);
});

test("an engine that took a call and never answered is a 503 engine_unresponsive, not a 500 (EFT-302)", async t => {
  const silent = () => Promise.reject(new EngineError("timeout_after_dispatch", "rex-effort serve: no answer to board"));
  const post = await bridge(t, httpHandlers({
    setupStatus: async () => ({}), portfolio: silent, board: silent,
  } as unknown as Parameters<typeof httpHandlers>[0], { ready: () => true, availability: () => "ready" }));
  const frozen = await post("board", "Demo");
  assert.equal(frozen.status, 503);
  assert.equal(frozen.body.code, "engine_unresponsive");
  assert.match(frozen.body.error, /did not answer in time/);
});
