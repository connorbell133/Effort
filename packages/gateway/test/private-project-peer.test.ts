import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { serveBridge } from "../src/http.ts";
import { sessionToken, SESSION_COOKIE } from "../src/bridgeAuth.ts";
import type { EngineOperation, EngineParams, EngineResult } from "@effort/client-ts";

const names = ["privateProjectInspect", "privateProjectLeadOpen", "privateProvisioningLookup"] as const;
const password = "synthetic-bridge-password";
const peerHeaders = { "x-effort-via": "1", authorization: `Bearer ${password}` };
const params = { host: "local", checkout: "/fixture/project" };

test("private project methods require an authenticated non-browser peer and do not widen browser discovery", async t => {
  let configured: string | null = password;
  let available = true;
  const calls: unknown[] = [];
  const surface = { portfolio: async () => ["mine"] };
  const handler = (name: typeof names[number]) => async (...args: unknown[]) => {
    calls.push([name, args]);
    return { accepted: true };
  };
  const peer = {
    available: async () => available,
    handlers: {
      privateProjectInspect: handler(names[0]),
      privateProjectLeadOpen: handler(names[1]),
      privateProvisioningLookup: handler(names[2]),
    },
  };
  const server = serveBridge(surface, () => () => {}, undefined, undefined, {
    own: { handlers: surface, subscribe: () => () => {} },
    auth: () => ({ password: configured, names: [] }),
    privateProjectPeer: peer,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const info = async (headers: Record<string,string>) =>
    (await (await fetch(base + "/bridge/info", { headers })).json()) as { methods: string[] };
  const call = (headers: Record<string,string>, method=names[0]) =>
    fetch(base + "/bridge/" + method, {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify([params]),
    });
  assert.deepEqual((await info(peerHeaders)).methods, ["portfolio", ...names]);
  assert.equal((await call(peerHeaders)).status, 200);
  assert.deepEqual(calls, [["privateProjectInspect", [params]]]);

  const cookie = `${SESSION_COOKIE}=${sessionToken(password)}`;
  const excludedHeaders: Record<string, string>[] = [
    { authorization: peerHeaders.authorization },
    { ...peerHeaders, origin: base },
    { ...peerHeaders, "sec-fetch-site": "same-origin" },
    { ...peerHeaders, cookie },
    { "x-effort-via": "1", cookie },
    { ...peerHeaders, "x-effort-via": "unrecognized" },
  ];
  for (const headers of excludedHeaders) {
    assert.deepEqual((await info(headers)).methods, ["portfolio"]);
    assert.equal((await call(headers)).status, 404);
  }
  assert.deepEqual((await info({ "x-effort-via": "1" })).methods, []);
  assert.equal((await call({ "x-effort-via": "1" })).status, 401);
  assert.deepEqual((await info({ ...peerHeaders, authorization: "Bearer wrong" })).methods, []);
  assert.equal((await call({ ...peerHeaders, authorization: "Bearer wrong" })).status, 401);

  available = false;
  assert.deepEqual((await info(peerHeaders)).methods, ["portfolio"]);
  assert.equal((await call(peerHeaders)).status, 404);
  available = true;
  configured = null;
  assert.deepEqual((await info(peerHeaders)).methods, ["portfolio"]);
  assert.equal((await call(peerHeaders)).status, 404);
  assert.equal(calls.length, 1, "no other context may dispatch a private project operation");
});

test("the private owner methods accept only checkout selection and exact lead receipts", async () => {
  const { privateProjectPeer } = await import("../src/privateProjectPeer.ts");
  const calls: Array<[string, unknown]> = [];
  let current = true;
  let changeAfterDispatch = false;
  let operations = ["project.inspect", "project.lead.open", "provisioning.lookup"];
  let result: unknown;
  const link = {
    version: 1 as const, runtime: "typescript" as const, implementation: "effort-node",
    generation: Symbol("owner"), get operations() { return operations; },
    assertCurrent() { assert(current, "owner changed"); },
    async requestEngine<K extends EngineOperation>(op: K, args: EngineParams<K>): Promise<EngineResult<K>> {
      calls.push([op, args]);
      if (changeAfterDispatch) current = false;
      return result as EngineResult<K>;
    },
  };
  const peer = privateProjectPeer(async () => link);
  assert(await peer.available());
  const inspect = { host: "local", key: '["local","/fixture/project"]', name: "project", root: "/fixture/project", selected: "/fixture/project", known: null };
  result = inspect;
  assert.deepEqual(await peer.handlers.privateProjectInspect(params), inspect);
  assert.deepEqual(calls[0], ["project.inspect", params]);
  const lead = { ...params, requestId: "request-1", expectedProject: inspect.key };
  result = { operation: "project.lead.open", requestId: "request-1", phase: "complete",
    effort: { host: "local", name: "lead", path: "/fixture/project", session: "session:fixture" } };
  assert.deepEqual(await peer.handlers.privateProjectLeadOpen(lead), result);
  assert.deepEqual(calls[1], ["project.lead.open", lead]);
  assert.deepEqual(await peer.handlers.privateProvisioningLookup({ requestId: "request-1" }), result);
  assert.deepEqual(calls[2], ["provisioning.lookup", { requestId: "request-1" }]);
  assert.deepEqual(Object.keys(peer.handlers).sort(), ["privateProjectInspect", "privateProjectLeadOpen", "privateProvisioningLookup"],
    "a peer cannot assign an effort to a project");
  for (const operation of ["effort.create", "effort.project.assign"]) {
    result = { operation, requestId: "request-1", phase: "complete" };
    assert.equal(await peer.handlers.privateProvisioningLookup({ requestId: "request-1" }), null);
  }
  const before = calls.length;
  for (const args of [
    { ...params, effort: "other" }, { host: "studio", checkout: "/fixture/project" },
    { host: "local", checkout: "../project" }, { host: "local", checkout: "/fixture/../project" },
  ]) await assert.rejects(peer.handlers.privateProjectInspect(args), { name: "BadRequest" });
  for (const args of [
    { ...lead, agent: "custom" }, { ...lead, effort: "other" },
    { ...lead, requestId: "invalid/request" },
    { ...lead, expectedProject: '["studio","/fixture/project"]' },
  ]) await assert.rejects(peer.handlers.privateProjectLeadOpen(args), { name: "BadRequest" });
  await assert.rejects(peer.handlers.privateProvisioningLookup({ requestId: "request-1", effort: "other" }), { name: "BadRequest" });
  assert.equal(calls.length, before, "invalid inputs never reach the owner");
  operations = ["project.inspect", "project.lead.open"];
  assert.equal(await peer.available(), false);
  await assert.rejects(peer.handlers.privateProjectLeadOpen(lead));
  assert.equal(calls.length, before);
  operations = ["project.inspect", "project.lead.open", "provisioning.lookup"];
  current = false;
  assert.equal(await peer.available(), false);
  await assert.rejects(peer.handlers.privateProjectLeadOpen(lead));
  assert.equal(calls.length, before);

  current = true;
  result = { operation: "project.lead.open", requestId: "other-request", phase: "complete" };
  await assert.rejects(peer.handlers.privateProvisioningLookup({ requestId: "request-1" }), /exact project lead receipt/);
  result = { operation: "project.lead.open", requestId: "request-1", phase: "in_progress" };
  changeAfterDispatch = true;
  await assert.rejects(peer.handlers.privateProjectLeadOpen(lead), /owner changed/);
  assert.equal(calls.length, before + 2, "owner change never retries the launch");
  assert.deepEqual(calls.at(-1), ["project.lead.open", lead]);
});

test("the peer transport requires authenticated explicit discovery, forbids redirects, and never treats pending as absent receipts", async t => {
  const { HostConnection, PeerReplyUncertain } = await import("../src/peers.ts");
  type Call = { method: string; init: RequestInit };
  const calls: Call[] = [];
  const connect = (auth: boolean, redirected = false) => {
    let code = 200;
    let reply: unknown = null;
    const get: typeof fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname.split("/").at(-1)!;
      if (path === "info") {
        const response = Response.json({ auth, version: "fixture", methods: ["portfolio", ...names] });
        Object.defineProperty(response, "redirected", { value: redirected });
        return response;
      }
      if (path === "events") {
        const stream = new ReadableStream<Uint8Array>({
          start(writer) {
            writer.enqueue(new TextEncoder().encode(": fixture\n\n"));
            init.signal?.addEventListener("abort", () => writer.close(), { once: true });
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      if (path === "portfolio") return Response.json([]);
      calls.push({ method: path, init });
      return Response.json(reply, { status: code });
    };
    const client = new HostConnection({ name: "studio", url: "http://studio.invalid" }, {
      emit: () => {}, version: "fixture", password, fetch: get, preserveUncertainty: true,
      forwardArgs: (_method, args) => [...args], forwardResult: (_method, result) => result,
    });
    t.after(() => client.stop());
    void client.start();
    return { client, respond(status: number, value: unknown) { code = status; reply = value; } };
  };
  const up = async (client: InstanceType<typeof HostConnection>) => {
    const deadline = Date.now() + 1000;
    while (client.status.state !== "up") {
      assert(Date.now() < deadline);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  const unauthenticated = connect(false);
  await up(unauthenticated.client);
  assert.deepEqual([...unauthenticated.client.advertisedMethods!], ["portfolio"]);
  await assert.rejects(unauthenticated.client.call("privateProjectInspect", [params]));
  assert.equal(calls.length, 0);
  const redirected = connect(true, true);
  await up(redirected.client);
  assert.deepEqual([...redirected.client.advertisedMethods!], ["portfolio"]);
  await assert.rejects(redirected.client.call("privateProjectInspect", [params]));
  assert.equal(calls.length, 0);

  const authenticated = connect(true);
  await up(authenticated.client);
  authenticated.respond(200, { local: true });
  assert.deepEqual(await authenticated.client.call("privateProjectInspect", [params]), { local: true });
  assert.equal(calls[0]!.init.redirect, "error");
  authenticated.respond(200, null);
  assert.equal(await authenticated.client.call("privateProvisioningLookup", [{ requestId: "request-1" }]), null);
  assert.equal(calls[1]!.init.redirect, "error");
  authenticated.respond(202, null);
  await assert.rejects(authenticated.client.call("privateProvisioningLookup", [{ requestId: "request-1" }]), PeerReplyUncertain);
  authenticated.respond(200, null);
  await assert.rejects(authenticated.client.call("privateProjectLeadOpen", [{ ...params, requestId: "request-1", expectedProject: '["local","/fixture/project"]' }]), PeerReplyUncertain);
  assert.equal(calls[3]!.init.redirect, "error");
});
