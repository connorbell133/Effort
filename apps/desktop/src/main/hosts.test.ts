import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyBoardPatch, checkBoardWatermark, reconcileBoard, type BoardObservation } from "../../../../engine/node/src/shared/boardRevisions.ts";
import type { BridgeEvent, EffortHome, EffortSummary } from "../../../../engine/node/src/shared/effort.ts";
import * as fixtures from "../../../../engine/node/src/shared/fixtures.ts";
import type { HostStatus } from "../../../../engine/node/src/shared/hostIds.ts";
import { checkHostUrl, hostPasswords, parseHosts, routeHosts, VIA_HEADER } from "./hosts.ts";
import { httpHandlers } from "@effort/gateway";
import { handlers, upkeepRequest } from "./handlers.ts";
import { createRunAction } from "./runActions.ts";
import { type Handlers, PENDING, serveBridge } from "./http.ts";

const until = async (ok: () => unknown, what: string, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

const row = (name: string): EffortSummary => ({ ...fixtures.portfolio[0]!, name, session: name, host: "local", orchestrator: "block:lead1", projectKey: JSON.stringify(["local", `/src/${name}`]) });

/** A host: its own handlers behind a real bridge on a free port, and a way to push its events. */
async function host(t: TestContext, handlers: Handlers, opts: { version?: string; own?: Handlers; info?: boolean; boardRevisions?: boolean; settingsWrites?: string; password?: () => string | null } = {}) {
  const subs = new Set<(e: BridgeEvent) => void>();
  const subscribe = (cb: (e: BridgeEvent) => void) => (subs.add(cb), () => subs.delete(cb));
  const server = serveBridge(handlers, subscribe, undefined, undefined, {
    ...(opts.info === false ? {} : { info: { version: opts.version ?? "1.0.0", boardRevisions: opts.boardRevisions, ...(opts.settingsWrites ? { settingsWrites: opts.settingsWrites } : {}) } }),
    ...(opts.own ? { own: { handlers: opts.own, subscribe } } : {}),
    ...(opts.password ? { auth: () => ({ password: opts.password!(), names: [] }) } : {}),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, emit: (e: BridgeEvent) => subs.forEach((cb) => cb(e)), subs, server };
}

/** This machine's router over `local`, with `hosts` as burst.json has them. */
function router(t: TestContext, local: Handlers, hosts: Record<string, string>, extra: {
  stateDir?: string; passwords?: Record<string, string>; fetch?: typeof fetch;
} = {}) {
  const events: BridgeEvent[] = [];
  const localSubs = new Set<(e: BridgeEvent) => void>();
  const saved: Record<string, string>[] = [];
  const all: Handlers = { portfolio: async () => [], poll: async () => {}, file: async () => { throw new Error("not an uploaded image"); }, dictate: async () => ({ text: "local" }), ...local };
  const r = routeHosts(all, {
    subscribe: (cb) => (localSubs.add(cb), () => localSubs.delete(cb)),
    hosts: () => hosts,
    saveHosts: async (next) => {
      saved.push(next);
      for (const k of Object.keys(hosts)) delete hosts[k];
      Object.assign(hosts, next);
    },
    addProject: async (path) => ({ name: "made", session: "made", path }),
    dictate: async (from, effort, block) => ({ text: `${effort} ${block} ${(await from.board(effort))?.name}` }),
    version: "1.0.0",
    retryMs: [20],
    ...(extra.fetch ? { fetch: extra.fetch } : {}),
    ...(extra.stateDir ? { stateDir: extra.stateDir } : {}),
    ...(extra.passwords ? { passwords: { read: () => ({ ...extra.passwords }), save: async (all) => { for (const k of Object.keys(extra.passwords!)) delete extra.passwords![k]; Object.assign(extra.passwords!, all); } } } : {}),
  });
  r.subscribe((e) => events.push(e));
  t.after(r.stop);
  const status = async (name: string) => ((await r.handlers.hosts()) as HostStatus[]).find((h) => h.name === name);
  const up = (name: string) => until(async () => (await status(name))?.state === "up" && (await status(name))!.efforts > 0, `${name} up`);
  return { ...r, events, saved, status, up, emitLocal: (e: BridgeEvent) => localSubs.forEach((cb) => cb(e)) };
}

test("a routed Run retries a lost peer reply on the original host with the same request ID", async t => {
  const journal = new Set<string>();
  const posted: unknown[][] = [];
  let oldCalls = 0;
  const remote = await host(t, { portfolio: async () => [row("Release @ QA")] }, { own: {
    portfolio: async () => [row("Release @ QA")],
    runReceipt: async (...args: unknown[]) => {
      posted.push(args);
      journal.add(args[4] as string);
      return { status: "done", value: { session: "session:remote", block: "block:result" } };
    },
  } });
  const legacy = await host(t, { portfolio: async () => [row("Old")], run: async () => { oldCalls++; return "block:legacy"; } });
  let responses = 0;
  const r = router(t, {}, { studio: remote.url, old: legacy.url }, {
    fetch: async (...args) => {
      const response = await fetch(...args);
      if (!String(args[0]).endsWith("/bridge/runReceipt")) return response;
      assert.equal(args[1]?.redirect, "error");
      responses++;
      if (responses === 1) {
        await response.body?.cancel();
        throw Error("Fixture dropped the completed Run reply");
      }
      if (responses === 2) {
        await response.body?.cancel();
        return Response.json({ status: "done", value: { session: "session:remote", block: "block:result@other" } });
      }
      if (responses === 3) {
        await response.body?.cancel();
        return Response.json({}, { status: 502 });
      }
      if (responses === 4) {
        await response.body?.cancel();
        return Response.json(null, { status: 202 });
      }
      return response;
    },
  });
  await Promise.all([r.up("studio"), r.up("old")]);
  const run = createRunAction(({ effort, block, command, requestId, requireCwd }) =>
    r.bindRun([effort, block, requireCwd, command, requestId], async () => assert.fail("Run went to the local host")));
  const command = "block:literal@studio";
  await assert.rejects(run("Release @ QA@studio", "block:source@studio", "/checkout", command), /Check the Board/);
  await assert.rejects(run("Release @ QA@studio", "block:source@studio", "", command), /Check the Board/);
  await assert.rejects(run("Release @ QA@studio", "block:source@studio", "", command), /Check the Board/);
  await assert.rejects(run("Release @ QA@studio", "block:source@studio", "", command), /Check the Board/);
  assert.equal(await run("Release @ QA@studio", "block:source@studio", "", command), "block:result@studio");
  assert.deepEqual(posted, Array.from({ length: 5 }, () => ["Release @ QA", "block:source", true, command, posted[0]![4]]));
  assert.equal(journal.size, 1);
  await assert.rejects(run("Release @ QA@studio", "block:source", "/checkout", command), /same host/);
  await assert.rejects(run("Old@old", "block:source@old", "/checkout", command), /does not advertise Run receipts/);
  assert.equal(oldCalls, 0);
});

test("a connection's address is https, or http on the tailnet or this machine, with nothing after it", () => {
  assert.equal(checkHostUrl("https://studio.example-tailnet.ts.net:8445/"), "https://studio.example-tailnet.ts.net:8445");
  assert.equal(checkHostUrl(" http://127.0.0.1:5199 "), "http://127.0.0.1:5199");
  assert.equal(checkHostUrl("https://effort.example.com"), "https://effort.example.com");
  for (const bad of ["studio", "http://effort.example.com", "http://10.0.0.5:5199", "ftp://x.ts.net", "https://x.ts.net/bridge", "https://u:p@x.ts.net", "https://x.ts.net?a=1", 5, null])
    assert.throws(() => checkHostUrl(bad), /address|not a URL/, String(bad));
  const problems: string[] = [];
  assert.deepEqual(parseHosts({ studio: "https://s.x.ts.net", local: "https://l.x.ts.net", Bad: "https://b.x.ts.net", mini: "http://evil.com" }, problems), [{ name: "studio", url: "https://s.x.ts.net" }]);
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /burst\.json hosts: local is not a name/);
  assert.deepEqual(parseHosts(undefined), []);
  assert.deepEqual(parseHosts(["https://s.x.ts.net"]), []);
});

test("every host's efforts are one portfolio, and a call goes to the host its ids name", async (t) => {
  const asked: unknown[][] = [];
  const studio = await host(t, {
    portfolio: async () => [row("main")],
    board: async (effort: string) => ({ ...fixtures.board("x"), name: effort, host: "local", orchestrator: "block:lead1" }),
    send: async (...args: unknown[]) => void asked.push(args),
    poll: async () => void asked.push(["poll"]),
    file: async (path: string) => (path === "/studio/a.png" ? "data:studio" : Promise.reject(new Error("not an uploaded image"))),
  });
  const mine: unknown[][] = [];
  const r = router(t, { portfolio: async () => [row("main")], board: async (effort: string) => ({ name: effort, host: "local" }), send: async (...args: unknown[]) => void mine.push(args) }, { studio: studio.url });
  await r.up("studio");

  const list = (await r.handlers.portfolio()) as EffortSummary[];
  assert.deepEqual(list.map((e) => [e.name, e.host, e.orchestrator]), [["main", "local", "block:lead1"], ["main@studio", "studio", "block:lead1@studio"]]);
  assert.deepEqual(JSON.parse(list[1]!.projectKey!), ["studio", "/src/main"]);

  assert.equal(((await r.handlers.board("main")) as { host: string }).host, "local");
  const home = (await r.handlers.board("main@studio")) as { name: string; host: string; orchestrator: string };
  assert.deepEqual([home.name, home.host, home.orchestrator], ["main@studio", "studio", "block:lead1@studio"]);

  await r.handlers.send("main@studio", "block:lead1@studio", "hello");
  await r.handlers.send("main", "block:lead1", "hello");
  assert.deepEqual(asked, [["main", "block:lead1", "hello"]]); // the host sees its own ids
  assert.deepEqual(mine, [["main", "block:lead1", "hello"]]);

  await r.handlers.poll();
  await until(() => asked.at(-1)?.[0] === "poll", "the other host asked to poll"); // a nudge: the other host is asked, not waited for
  assert.equal(await r.handlers.file("/studio/a.png"), "data:studio"); // not this machine's: the host that has it
  await assert.rejects(() => r.handlers.file("/nowhere.png"), /not an uploaded image/);
  assert.deepEqual(await r.handlers.dictate("main@studio", "block:lead1@studio", "pcm"), { text: "main@studio block:lead1@studio main@studio" });
  assert.deepEqual(await r.handlers.dictate("main", null, "pcm"), { text: "local" });
});

test("polling every host answers once this host is asked, not after the slowest other host (EFT-287)", async (t) => {
  let answer: () => void = () => {};
  let asked = false;
  const studio = await host(t, {
    portfolio: async () => [row("main")],
    poll: () => new Promise<void>((resolve) => { asked = true; answer = resolve; }),
  });
  let local = 0;
  const r = router(t, { poll: async () => { local++; } }, { studio: studio.url });
  await r.up("studio");
  // On main this waited for studio, holding the browser's request (and its connection) open until studio answered.
  const done = await Promise.race([r.handlers.poll().then(() => "answered"), new Promise((resolve) => setTimeout(resolve, 1000, "waiting"))]);
  assert.equal(done, "answered");
  assert.equal(local, 1);
  await until(() => asked, "studio asked to poll");
  answer();
});

test("a host's events arrive named for it, and its summary patches keep the portfolio current", async (t) => {
  let rows = [row("main")];
  const studio = await host(t, { portfolio: async () => rows });
  const r = router(t, {}, { studio: studio.url });
  await r.up("studio");
  r.events.length = 0;

  studio.emit({ effort: "main", block: "block:aa11" });
  await until(() => r.events.some((e) => !("patch" in e) && e.effort === "main@studio"), "the change");
  assert.deepEqual(r.events.find((e) => !("patch" in e) && e.effort), { effort: "main@studio", block: "block:aa11@studio" });

  studio.emit({ patch: { summary: { ...row("docs"), needs_you: 2 } } });
  await until(async () => ((await r.handlers.portfolio()) as EffortSummary[]).some((e) => e.name === "docs@studio"), "the patched row");
  assert.ok(r.events.some((e) => "patch" in e && "summary" in e.patch && e.patch.summary.name === "docs@studio" && e.patch.summary.host === "studio"));

  rows = [row("main"), row("docs"), row("api")];
  studio.emit({ portfolio: true }); // its list changed: read again
  await until(async () => ((await r.handlers.portfolio()) as EffortSummary[]).length === 3, "the new list");
  studio.emit({ dictation: true }); // its own speech model: nothing of this machine's
  studio.emit({ effort: "api" });
  await until(() => r.events.some((e) => !("patch" in e) && e.effort === "api@studio"), "the later change");
  assert.ok(!r.events.some((e) => !("patch" in e) && e.dictation));
});

test("a fork action crosses the remote HTTP bridge with its full checkout selection", async (t) => {
  let request: unknown[] | undefined;
  const studio = await host(t, {
    portfolio: async () => [row("main")],
    checkoutAction: async (...args: unknown[]) => { request = args; return "forked on Studio"; },
  });
  const r = router(t, { checkoutAction: async () => { throw new Error("wrong host"); } }, { studio: studio.url });
  await r.up("studio");
  const expected = { main: "/studio/repo", branch: "main", head: "abcdef00", parent: null, baseCommit: null, fork: null };
  assert.equal(await r.handlers.checkoutAction("main@studio", "fork", "/studio/repo", "Side", expected), "forked on Studio");
  assert.deepEqual(request, ["main", "fork", "/studio/repo", "Side", expected]);
});

test("browser HTTP and SSE recover remote revisions and a downstream restart with the gateway's Rex down", async (t) => {
  const board = (epoch: string, sequence: number): EffortHome => {
    const home = fixtures.board("Demo");
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString();
    return { ...home, session: `${epoch} ${sequence}`, at, revision: { host: "local", epoch, sequence, observedAt: at } };
  };
  let snapshot = board("first", 1);
  let pending = false;
  const studio = await host(t, { portfolio: async () => [row("Demo")], board: async () => pending ? PENDING : snapshot }, { boardRevisions: true });
  const laptop = await host(t, { portfolio: async () => [row("Demo")], board: async () => board("laptop", 6) });
  const r = router(t, { board: async () => { throw new Error("local engine is unavailable"); } }, { studio: studio.url, laptop: laptop.url });
  await Promise.all([r.up("studio"), r.up("laptop")]);
  assert.ok(r.events.some((e) => !("patch" in e) && e.host === "studio" && !e.legacyBoards));
  assert.ok(r.events.some((e) => !("patch" in e) && e.host === "laptop" && e.legacyBoards));

  const gateway = serveBridge(httpHandlers(handlers, { ready: () => false, offlineReads: r.offlineReads }), r.subscribe);
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const post = (method: string, ...args: string[]) => fetch(`${url}/bridge/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args),
  });
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  assert.equal((await post("board", "Demo")).status, 202);
  assert.deepEqual((await (await post("portfolio")).json()).map((s: EffortSummary) => s.name).sort(), ["Demo@laptop", "Demo@studio"]);
  const read = async (host: string): Promise<BoardObservation | null> => {
    const home: EffortHome | null = await (await post("board", `Demo@${host}`)).json();
    return home && { home, retiredEpochs: [] };
  };
  let current = (await read("studio"))!;
  const healthy = (await read("laptop"))!;
  assert.deepEqual(current.home.revision, { ...snapshot.revision, host: "studio" });

  const stream = new AbortController();
  t.after(() => stream.abort());
  const response = await fetch(`${url}/bridge/events`, { signal: stream.signal });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const events: BridgeEvent[] = [];
  void (async () => {
    let buffer = "";
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
      }
    }
  })().catch((error) => { if (!stream.signal.aborted) throw error; });

  snapshot = board("first", 3);
  studio.emit({ patch: { effort: "Demo", home: snapshot, revision: snapshot.revision } });
  await until(() => events.length > 0, "browser patch");
  const full = events.shift()!;
  assert.ok("patch" in full && "home" in full.patch);
  assert.equal(full.patch.home.host, "studio");
  assert.deepEqual(full.patch.revision, full.patch.home.revision);
  assert.equal(applyBoardPatch(current, full.patch), null); // revision 2 was dropped
  pending = true;
  assert.strictEqual(reconcileBoard(current, await read("studio")), current);
  pending = false;
  current = reconcileBoard(current, await read("studio"))!;
  assert.equal(current.home.revision?.sequence, 3);

  const late = board("first", 2);
  studio.emit({ patch: { effort: "Demo", fields: { session: late.session }, revision: late.revision } });
  studio.emit({ patch: { effort: "Demo", fields: { session: snapshot.session }, revision: snapshot.revision } });
  await until(() => events.length >= 2, "late and replayed browser patches");
  for (const e of events.splice(0)) if ("patch" in e) assert.strictEqual(applyBoardPatch(current, e.patch), current);

  snapshot = board("restarted", 1);
  studio.server.closeAllConnections(); // the browser's connection to the gateway remains open
  await until(() => events.some((e) => !("patch" in e) && e.host === "studio"), "scoped downstream reconnect");
  assert.ok(!events.some((e) => !("patch" in e) && e.host === "laptop"));
  current = reconcileBoard(current, await read("studio"))!;
  assert.equal(current.home.revision?.epoch, "restarted");
  assert.deepEqual(await read("laptop"), healthy);

  // A closed effort has no subsequent periodic deltas. Its closing summary announces the missing final Board.
  snapshot = { ...board("restarted", 2), blocks: [], engine: null };
  studio.emit({ patch: { summary: { ...row("Demo"), live: false }, boardRevision: snapshot.revision } });
  const closingSummary = () => events.find((e) => "patch" in e && "summary" in e.patch);
  await until(closingSummary, "scoped closing watermark");
  const summary = closingSummary()!;
  assert.ok("patch" in summary && "summary" in summary.patch && summary.patch.boardRevision);
  assert.equal(summary.patch.summary.name, "Demo@studio");
  assert.equal(summary.patch.boardRevision.host, "studio");
  assert.strictEqual(checkBoardWatermark(healthy, summary.patch.boardRevision), healthy);
  assert.equal(checkBoardWatermark(current, summary.patch.boardRevision), null);
  current = reconcileBoard(current, await read("studio"))!;
  assert.deepEqual(current.home.blocks, []);
});

test("a request from another Effort is answered for the host alone, so two hosts never answer in circles", async (t) => {
  const studio = await host(t, { portfolio: async () => [row("main"), { ...row("far"), host: "elsewhere" }] }, { own: { portfolio: async () => [row("main")] } });
  const r = router(t, {}, { studio: studio.url });
  await r.up("studio");
  assert.deepEqual(((await r.handlers.portfolio()) as EffortSummary[]).map((e) => e.name), ["main@studio"]);
  // A browser (no header) still gets everything that host shows.
  const all = await (await fetch(`${studio.url}/bridge/portfolio`, { method: "POST", headers: { "content-type": "application/json" }, body: "[]" })).json();
  assert.equal(all.length, 2);
  const own = await (await fetch(`${studio.url}/bridge/portfolio`, { method: "POST", headers: { "content-type": "application/json", [VIA_HEADER]: "1" }, body: "[]" })).json();
  assert.equal(own.length, 1);
  // The router's own handlers for such a request: this host's, and no connections to pass on.
  assert.deepEqual(await r.own.hosts(), []);
  await assert.rejects(() => r.own.hostSet(), /not through another host/);
  assert.deepEqual(await r.own.addProject("studio", "/src/web"), { name: "made", session: "made", path: "/src/web" });
});

test("a host that is not reachable shows its last portfolio with nothing live, and fails its calls at once", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "effort-hosts-"));
  const studio = await host(t, { portfolio: async () => [{ ...row("main"), live: true }], board: async () => ({ name: "main" }) });
  const first = router(t, {}, { studio: studio.url }, { stateDir });
  await first.up("studio");
  await until(() => { try { return JSON.parse(readFileSync(join(stateDir, "hosts/studio.json"), "utf8")).summaries.length === 1; } catch { return false; } }, "the saved portfolio");
  assert.equal(JSON.parse(readFileSync(join(stateDir, "hosts/studio.json"), "utf8")).summaries[0].name, "main"); // as the host said it
  first.stop();
  studio.server.closeAllConnections();
  await new Promise((r) => studio.server.close(r));

  const again = router(t, { board: async () => ({ name: "main" }) }, { studio: studio.url }, { stateDir });
  await until(async () => (await again.status("studio"))?.state === "down", "down");
  const status = (await again.status("studio"))!;
  assert.match(status.error!, /studio is not reachable/);
  assert.equal(status.efforts, 1);
  const [saved] = (await again.handlers.portfolio()) as EffortSummary[];
  assert.deepEqual([saved!.name, saved!.host, saved!.live], ["main@studio", "studio", false]);
  const started = Date.now();
  await assert.rejects(() => again.handlers.board("main@studio"), /studio is not reachable/);
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(await again.handlers.board("main"), { name: "main" });

  const web = await host(t, httpHandlers({ ...handlers, board: again.handlers.board }, { ready: () => true }));
  const board = (effort: string) => fetch(web.url + "/bridge/board", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([effort]),
  });
  // A host that is down is the host being away, not a failed request: 503 with its code (EFT-302).
  const away = await board("main@studio");
  assert.equal(away.status, 503);
  const reply = await away.json() as { error: string; code: string };
  assert.equal(reply.code, "host_unreachable");
  assert.match(reply.error, /studio is not reachable/);
  const local = await board("main");
  assert.equal(local.status, 200);
  assert.deepEqual(await local.json(), { name: "main" });
});

test("a host's refusal of a request stays a refusal here: its 400 and 404 are not turned into 500 (EFT-332)", async (t) => {
  const studio = await host(t, {
    portfolio: async () => [row("main")],
    board: async () => { throw Object.assign(new Error("Invalid parameters for board."), { name: "EngineError", code: "invalid_request" }); },
    notes: async () => { throw new Error("no Rex session named gone"); },
  });
  const r = router(t, { board: async () => ({}), notes: async () => "" }, { studio: studio.url });
  await r.up("studio");
  const web = await host(t, httpHandlers({ ...handlers, board: r.handlers.board, notes: r.handlers.notes }, { ready: () => true }));
  const post = (method: string, effort: string) => fetch(web.url + "/bridge/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([effort]),
  });
  const refused = await post("board", "main@studio");
  assert.equal(refused.status, 400);
  assert.equal((await refused.json() as { code: string }).code, "invalid_request");
  const missing = await post("notes", "main@studio");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as { code: string }).code, "not_found");
});

test("a host comes back by itself", async (t) => {
  const studio = await host(t, { portfolio: async () => [row("main")] });
  const port = (studio.server.address() as AddressInfo).port;
  const r = router(t, {}, { studio: studio.url });
  await r.up("studio");
  studio.server.closeAllConnections();
  await new Promise((done) => studio.server.close(done));
  await until(async () => (await r.status("studio"))?.state === "down", "down");
  const back = serveBridge({ portfolio: async () => [row("main"), row("docs")] }, () => () => {}, undefined, undefined, { info: { version: "1.0.0" } });
  await new Promise<void>((done) => back.listen(port, "127.0.0.1", done));
  t.after(() => (back.closeAllConnections(), back.close()));
  await until(async () => (await r.status("studio"))?.state === "up" && (await r.status("studio"))!.efforts === 2, "up again");
});

test("another version is said, and a method the host lacks fails with what to do", async (t) => {
  const old = await host(t, { portfolio: async () => [row("main")] }, { version: "0.9.0" });
  const older = await host(t, { portfolio: async () => [row("main")] }, { info: false }); // before /bridge/info
  const r = router(t, { burst: async () => "local" }, { old: old.url, older: older.url });
  // A host is outdated as soon as its event stream opens; its efforts are read after that.
  await until(async () => (await Promise.all(["old", "older"].map(r.status))).every((s) => s?.state === "outdated" && s.efforts === 1), "outdated");
  assert.match((await r.status("old"))!.error!, /It runs Effort 0\.9\.0; this is 1\.0\.0/);
  assert.equal((await r.status("older"))!.version, null);
  assert.equal(((await r.handlers.portfolio()) as EffortSummary[]).length, 2); // still used
  await assert.rejects(() => r.handlers.burst("main@old", { task: "x" }), /old runs Effort 0\.9\.0, which has no burst\. Update Effort there\./);
});

test("a connection says how its host takes config writes, so Settings offers only what that host accepts (EFT-285)", async (t) => {
  const headless = await host(t, { portfolio: async () => [row("main")] }, { settingsWrites: "scoped" }); // serve --http
  const desktop = await host(t, { portfolio: async () => [row("main")] });
  const odd = await host(t, { portfolio: async () => [row("main")] }, { settingsWrites: "everything" });
  const r = router(t, {}, { headless: headless.url, desktop: desktop.url, odd: odd.url });
  await Promise.all(["headless", "desktop", "odd"].map(r.up));
  assert.equal((await r.status("headless"))!.settingsWrites, "scoped");
  assert.equal("settingsWrites" in (await r.status("desktop"))!, false);
  assert.equal("settingsWrites" in (await r.status("odd"))!, false); // only a value it knows
});

test("connections are added and removed in settings, and a settings change on this host is noticed", async (t) => {
  const studio = await host(t, { portfolio: async () => [row("main")], addProject: async (h: string, path: string) => ({ host: "local", name: "web", session: "web", path: `${h}:${path}` }) });
  const hosts: Record<string, string> = {};
  const r = router(t, {}, hosts);
  assert.deepEqual(await r.handlers.hosts(), []);

  await assert.rejects(() => r.handlers.hostSet("local", studio.url), /not "local"/);
  await assert.rejects(() => r.handlers.hostSet("studio", "http://elsewhere.example.com"), /outside your tailnet .* is https/);
  assert.deepEqual(((await r.handlers.hostSet("studio", studio.url)) as HostStatus[]).map((h) => h.name), ["studio"]);
  assert.deepEqual(r.saved.at(-1), { studio: studio.url });
  await r.up("studio");
  assert.deepEqual(await r.handlers.addProject("studio", "/src/web", "codex"), { host: "studio", name: "web@studio", session: "web", path: "local:/src/web" });
  assert.deepEqual(await r.handlers.addProject("local", "/src/web", null), { name: "made", session: "made", path: "/src/web" }); // null: how an absent agent arrives over HTTP
  await assert.rejects(() => r.handlers.addProject("studio", "web"), /absolute path/);
  await assert.rejects(() => r.handlers.addProject("nowhere", "/src/web"), /no connection named nowhere/);

  // Edited in burst.json by hand, or by `config set`: the host's own setup event says to look again.
  hosts.mini = studio.url;
  delete hosts.studio;
  r.emitLocal({ setup: true });
  await until(async () => ((await r.handlers.hosts()) as HostStatus[]).map((h) => h.name).join() === "mini", "the edited list");
  assert.deepEqual(await r.handlers.hostSet("mini", null), []);
  assert.deepEqual(r.saved.at(-1), {});
  assert.deepEqual(await r.handlers.portfolio(), []);
});

test("this host's portfolio not loaded yet stays not loaded", async (t) => {
  const r = router(t, { portfolio: async () => PENDING }, {});
  assert.equal(await r.handlers.portfolio(), PENDING);
  const offline = router(t, { portfolio: async () => { throw new Error("local Rex is down"); } }, {});
  await assert.rejects(() => offline.handlers.portfolio(), /local Rex is down/);
});

test("the desktop gets reachable remote efforts while the local Rex portfolio is pending or fails", async (t) => {
  const studio = await host(t, { portfolio: async () => [row("main")] });
  let stopped = false;
  const r = router(t, { portfolio: async () => {
    if (stopped) throw new Error("local Rex is down");
    return PENDING;
  } }, { studio: studio.url });
  await r.up("studio");
  const pending = (await r.handlers.portfolio()) as EffortSummary[];
  assert.deepEqual(pending.map((e) => e.name), ["main@studio"]);
  stopped = true;
  assert.deepEqual(await r.handlers.portfolio(), pending);
});

test("offline portfolio keeps local summary changes received during a stale read and preserves remote rows", async (t) => {
  const studio = await host(t, { portfolio: async () => [row("main")] });
  const original = { ...row("main"), live: true };
  const updated = { ...original, live: false, needs_you: 2 };
  const added = row("new-local-effort");
  let read: () => Promise<unknown> = async () => [original];
  const r = router(t, { portfolio: () => read() }, { studio: studio.url });
  await r.up("studio");
  const initial = await r.handlers.portfolio() as EffortSummary[];
  const remote = initial[1]!;
  assert.equal(remote.name, "main@studio");
  let returnStale: ((value: EffortSummary[]) => void) | undefined;
  read = () => new Promise((resolve) => { returnStale = resolve; });
  const desktop = r.handlers.portfolio();
  await until(() => returnStale, "the in-flight local snapshot");
  r.emitLocal({ patch: { summary: updated } });
  r.emitLocal({ patch: { summary: added } });
  const newest = [updated, added, remote];
  assert.deepEqual(r.offlineReads.portfolio(), newest);
  returnStale!([original]);
  assert.deepEqual(await desktop, newest);

  read = async () => { throw new Error("local Rex is down"); };
  assert.deepEqual(await r.handlers.portfolio(), newest);
  assert.deepEqual(r.offlineReads.portfolio(), newest);
});

test("summary patches before the first local snapshot survive pending and seed the complete portfolio", async (t) => {
  const early = { ...row("main"), needs_you: 2 };
  const other = row("another");
  let read: () => Promise<unknown> = async () => PENDING;
  const r = router(t, { portfolio: () => read() }, {});
  r.emitLocal({ patch: { summary: early } });
  assert.deepEqual(await r.handlers.portfolio(), [early]);
  assert.deepEqual(r.offlineReads.portfolio(), [early]);

  read = async () => [row("main"), other];
  assert.deepEqual(await r.handlers.portfolio(), [early, other]);

  // A later complete snapshot can remove an effort when there is no intervening patch to preserve.
  read = async () => [other];
  assert.deepEqual(await r.handlers.portfolio(), [other]);
});

test("an upkeep for one block names exactly that block, and only retire takes one", () => {
  assert.deepEqual(upkeepRequest("main", "retire", [], "block:a"), { effort: "main", action: "retire", block: "block:a", exactBlock: true });
  assert.deepEqual(upkeepRequest("main", "retire"), { effort: "main", action: "retire" });
  assert.throws(() => upkeepRequest("main", "close", [], "block:a"), /Only retire/);
  assert.throws(() => upkeepRequest("main", "retire", [], null as unknown as string), /Only retire/);
});

test("an upkeep for one block is not passed on to another host, which may ignore the block", async (t) => {
  const calls: unknown[][] = [];
  const upkeep = (at: string) => ({
    portfolio: async () => [row("main")],
    upkeepPreview: async (...args: unknown[]) => (calls.push([at, "upkeepPreview", ...args]), { lines: [], resources: [] }),
    upkeepApply: async (...args: unknown[]) => (calls.push([at, "upkeepApply", ...args]), { lines: [], resources: [] }),
  });
  const studio = await host(t, upkeep("studio"));
  const r = router(t, upkeep("local"), { studio: studio.url });
  await until(async () => ((await r.handlers.hosts()) as HostStatus[])[0]?.state === "up", "the connection");
  const refused = { name: "BadRequest", message: /only on that block's own host/ };
  await assert.rejects(() => r.handlers.upkeepPreview("main@studio", "retire", [], "block:a@studio"), refused);
  await assert.rejects(() => r.handlers.upkeepApply("main@studio", "retire", [{ id: "a", fingerprint: "b" }], [], "block:a@studio"), refused);
  assert.deepEqual(calls, []);
  // The whole effort's upkeep still goes there, and one block's still runs here.
  await r.handlers.upkeepPreview("main@studio", "retire", []);
  await r.handlers.upkeepPreview("main", "retire", [], "block:a");
  assert.deepEqual(calls, [["studio", "upkeepPreview", "main", "retire", []], ["local", "upkeepPreview", "main", "retire", [], "block:a"]]);
});

test("a problem in burst.json's hosts is listed, not thrown", async (t) => {
  const r = router(t, {}, { Bad: "https://x.ts.net" } as Record<string, string>);
  const [problem] = (await r.handlers.hosts()) as HostStatus[];
  assert.equal(problem!.state, "down");
  assert.match(problem!.error!, /Bad is not a name/);
});

test("a host with a password is locked until the connection has it, and a wrong one is not saved", async (t) => {
  let password: string | null = "s3cret";
  const studio = await host(t, { portfolio: async () => [row("main")], board: async (e) => ({ name: e }) }, { password: () => password });
  const passwords: Record<string, string> = {};
  const r = router(t, { board: async () => null }, { studio: studio.url }, { passwords });

  await until(async () => (await r.status("studio"))?.state === "locked", "studio locked");
  // The status is the host's answer only: each client's Connections page names its own control (EFT-326).
  assert.equal((await r.status("studio"))!.error, "studio asks for its bridge password.");
  assert.equal((await r.status("studio"))!.password, false);
  // A failed call has no page around it, so it says where the password is set.
  await assert.rejects(() => r.handlers.board("main@studio"), /^Error: studio asks for its bridge password\. .*desktop app, in Settings → Connections\.$/);

  // Saving checks with the host first: nothing wrong is kept, and none given is said.
  await assert.rejects(() => r.handlers.hostSet("studio", studio.url, "wrong"), /studio did not accept that password/);
  await assert.rejects(() => r.handlers.hostSet("lab", studio.url), /lab asks for its bridge password/);
  await assert.rejects(() => r.handlers.hostSet("studio", studio.url, ""), /bridge password, or none/);
  assert.deepEqual(passwords, {});
  assert.deepEqual(r.saved, []);

  await r.handlers.hostSet("studio", studio.url, " s3cret ");
  assert.deepEqual(passwords, { studio: "s3cret" });
  await r.up("studio");
  assert.equal((await r.status("studio"))!.password, true);
  assert.deepEqual(await r.handlers.board("main@studio"), { name: "main@studio" });
  assert.doesNotMatch(JSON.stringify(await r.handlers.hosts()), /s3cret/); // never the password itself

  // The host's password changes: the connection says so, and the new one brings it back.
  password = "another";
  await assert.rejects(() => r.handlers.board("main@studio"), /did not accept the saved password\. .*Settings → Connections/); // the open connection learns it from a call
  await until(async () => (await r.status("studio"))?.state === "locked", "studio locked again");
  assert.equal((await r.status("studio"))!.error, "studio did not accept the saved password.");
  assert.equal(((await r.handlers.portfolio()) as EffortSummary[])[0]!.live, false);
  await r.handlers.hostSet("studio", studio.url, "another");
  await r.up("studio");

  // A host with no password takes none, and removing a connection forgets its password.
  password = null;
  await assert.rejects(() => r.handlers.hostSet("studio", studio.url, "another"), /has no bridge password set/);
  await r.handlers.hostSet("studio", studio.url, null);
  assert.deepEqual(passwords, {});
  await r.up("studio");
  passwords.studio = "left";
  await r.handlers.hostSet("studio", null);
  assert.deepEqual(passwords, {});
});

test("connections' passwords are kept in a file only its owner reads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-passwords-"));
  const store = hostPasswords(join(dir, "host-passwords.json"));
  assert.deepEqual(store.read(), {});
  await store.save({ studio: "s3cret" });
  assert.deepEqual(store.read(), { studio: "s3cret" });
  assert.equal(statSync(join(dir, "host-passwords.json")).mode & 0o777, 0o600);
});
