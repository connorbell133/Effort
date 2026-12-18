import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkHostUrl, parseHosts } from "../../packages/gateway/src/hostAddress.ts";
import { validHostName } from "../../packages/gateway/src/hostIds.ts";
import { checkPassword, hostPasswords } from "../../packages/gateway/src/peers.ts";
import { createConnectionControls } from "./connection-controls.mjs";

const old = "http://127.0.0.1:12221";
const other = "http://127.0.0.1:12222";
const synthetic = randomUUID();
const replacement = randomUUID();

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "rune-connection-controls-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const settings = join(home, "burst.json");
  const passwordFile = join(home, "host-passwords.json");
  const passwords = hostPasswords(passwordFile);
  const saveRoutes = hosts => writeFileSync(settings, JSON.stringify({ hosts }));
  const readRoutingSettings = () => JSON.parse(readFileSync(settings, "utf8"));
  const state = { auth: synthetic, probes: 0, operations: ["hosts.routes.set"], calls: [] };
  const server = createServer((req, res) => {
    state.probes++;
    assert.equal(req.url, "/bridge/info");
    assert.equal(req.headers["x-effort-via"], "1");
    const accepted = req.headers.authorization === `Bearer ${state.auth}`;
    res.setHeader("content-type", "application/json");
    // A hostile peer's error must never make it into the adapter's response.
    if (state.auth && req.headers.authorization && !accepted) {
      res.writeHead(403).end(JSON.stringify({ error: req.headers.authorization }));
    } else {
      res.end(JSON.stringify({ auth: !!state.auth, methods: accepted ? ["portfolio"] : [] }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = `http://127.0.0.1:${server.address().port}`;
  saveRoutes({ studio: old, spare: other });
  await passwords.save({ studio: synthetic, spare: randomUUID() });
  const fakeClient = {
    async ownerLink() {
      return {
        operations: state.operations,
        assertCurrent() {},
        async requestEngine(op, params) {
          assert.equal(op, "hosts.routes.set");
          state.calls.push(params.routes);
          await state.beforeSave?.();
          saveRoutes(Object.fromEntries(params.routes.map(({ name, url }) => [name, url])));
          await state.afterSave?.();
          return { ok: true };
        },
      };
    },
  };
  function makeControls(localClient = fakeClient) {
    return createConnectionControls({
      localClient,
      passwords: {
        readStrict: () => passwords.readStrict(),
        async save(next) {
          await state.beforePasswordSave?.();
          await passwords.save(next);
        },
      },
      readRoutingSettings, checkHostUrl, parseHosts, validHostName,
      async checkPassword(...args) {
        await checkPassword(...args);
        await state.afterProbe?.();
      },
    });
  }
  const controls = makeControls();
  const edit = (url, password, expectedUrl = old) =>
    controls.apply({ kind: "edit", name: "studio", url, expectedUrl }, password);
  return { address, controls, edit, state, readRoutingSettings, saveRoutes, passwords, passwordFile, home, makeControls };
}

test("known route and password actions use the exact host and refresh routes without secret values", async t => {
  const { address, controls, edit, state, passwords, passwordFile } = await fixture(t);
  const keep = await edit(`  ${address}/  `);
  assert.deepEqual(keep, { changedHost: "studio", routes: [{ name: "studio", url: address }, { name: "spare", url: other }] });
  assert.equal(passwords.read().studio === synthetic, true);

  state.auth = replacement;
  assert.equal((await edit(address, ` ${replacement} `, address)).changedHost, "studio");
  assert.equal(passwords.read().studio === replacement, true);
  assert.equal(state.calls.length, 1, "password-only edit does not replace routes");

  state.auth = undefined;
  assert.equal((await edit(address, null, address)).changedHost, "studio");
  assert.equal(Object.hasOwn(passwords.read(), "studio"), false);
  assert.equal(statSync(passwordFile).mode & 0o777, 0o600);

  await controls.apply({ kind: "add", name: "constructor", url: address });
  const removed = await controls.apply({ kind: "remove", name: "spare", expectedUrl: other });
  assert.deepEqual(removed.routes, [{ name: "studio", url: address }, { name: "constructor", url: address }]);
  assert.deepEqual(Object.keys(passwords.read()), []);
});

test("validation, stale identity and unavailable negotiation never change persisted data", async t => {
  const { address, controls, edit, state, passwords, readRoutingSettings } = await fixture(t);
  await assert.rejects(edit(address, replacement), {
    code: "password_rejected",
    message: "The host did not accept these password settings.",
  });
  await assert.rejects(edit(address, null), { code: "password_rejected" });
  await assert.rejects(edit("fixture-opaque-input", replacement), { code: "invalid_url" });
  await assert.rejects(edit(address, undefined, other), { code: "stale_connection" });
  await assert.rejects(controls.apply({ kind: "add", name: "studio", url: address }), { code: "stale_connection" });
  const probes = state.probes;
  state.operations = [];
  await assert.rejects(edit(address), { code: "owner_unavailable" });
  assert.equal(state.probes, probes);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(readRoutingSettings().hosts, { studio: old, spare: other });
  assert.equal(passwords.read().studio === synthetic, true);
});

test("a refused route write keeps the original password and a lost reply uses read-back without replay", async t => {
  const { address, edit, state, passwords, readRoutingSettings } = await fixture(t);
  state.auth = replacement;
  state.beforeSave = () => { throw Error("fixture refusal"); };
  await assert.rejects(edit(address, replacement), { code: "route_save_failed" });
  assert.equal(passwords.read().studio === synthetic, true);
  assert.deepEqual(readRoutingSettings().hosts, { studio: old, spare: other });

  state.beforeSave = undefined;
  state.afterSave = () => { throw Object.assign(Error("fixture lost reply"), { afterDispatch: true }); };
  assert.equal((await edit(address, replacement)).changedHost, "studio");
  assert.equal(state.calls.length, 2);
  assert.equal(passwords.read().studio === replacement, true);
});

test("unconfirmed saves without read-back leave credentials alone", async t => {
  const { address, edit, state, passwords } = await fixture(t);
  state.beforeSave = () => { throw Object.assign(Error("fixture lost reply"), { afterDispatch: true }); };
  await assert.rejects(edit(address), { code: "save_unconfirmed" });
  assert.equal(state.calls.length, 1);
  assert.equal(passwords.read().studio === synthetic, true);
});

test("a lost reply followed by a different same-name address leaves credentials alone", async t => {
  const { address, edit, state, passwords, readRoutingSettings, saveRoutes } = await fixture(t);
  state.auth = replacement;
  state.afterSave = () => {
    saveRoutes({ ...readRoutingSettings().hosts, studio: other });
    throw Object.assign(Error("fixture lost reply"), { afterDispatch: true });
  };
  await assert.rejects(edit(address, replacement), { code: "save_unconfirmed" });
  assert.equal(readRoutingSettings().hosts.studio, other);
  assert.equal(passwords.read().studio === synthetic, true);
  assert.equal(state.calls.length, 1);
});

test("failed password persistence restores only the edited route and retains intervening unrelated changes", async t => {
  const { address, edit, state, passwords, readRoutingSettings, saveRoutes } = await fixture(t);
  state.auth = replacement;
  state.beforePasswordSave = () => {
    saveRoutes({ ...readRoutingSettings().hosts, spare: old });
    throw Error("fixture disk failure");
  };
  await assert.rejects(edit(address, replacement), { code: "password_save_failed" });
  assert.deepEqual(readRoutingSettings().hosts, { studio: old, spare: old });
  assert.equal(passwords.read().studio === synthetic, true);
  assert.equal(state.calls.length, 2);
});

test("serialized actions preserve both routes and refresh against edits made during validation", async t => {
  const { address, controls, edit, state, readRoutingSettings, saveRoutes } = await fixture(t);
  state.afterProbe = () => {
    state.afterProbe = undefined;
    saveRoutes({ ...readRoutingSettings().hosts, spare: old });
  };
  const [first, second] = await Promise.all([
    edit(address),
    controls.apply({ kind: "remove", name: "spare", expectedUrl: old }),
  ]);
  assert.deepEqual(first.routes, [{ name: "studio", url: address }, { name: "spare", url: old }]);
  assert.deepEqual(second.routes, [{ name: "studio", url: address }]);
});

test("unreadable credentials cannot be replaced by an empty store", async t => {
  const { address, edit, state, passwordFile } = await fixture(t);
  writeFileSync(passwordFile, "invalid fixture");
  await assert.rejects(edit(address), { code: "settings_unavailable" });
  assert.equal(state.probes, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(readFileSync(passwordFile, "utf8"), "invalid fixture");
});

test("a definitive refusal does not pair a password with another writer's matching address", async t => {
  const { address, edit, state, passwords, readRoutingSettings, saveRoutes } = await fixture(t);
  state.auth = replacement;
  state.beforeSave = () => {
    saveRoutes({ ...readRoutingSettings().hosts, studio: address });
    throw Error("fixture refusal");
  };
  await assert.rejects(edit(address, replacement), { code: "route_save_failed" });
  assert.equal(passwords.read().studio === synthetic, true);
});

test("password rollback does not restore an address over a newer change to the same name", async t => {
  const { address, edit, state, passwords, readRoutingSettings, saveRoutes } = await fixture(t);
  state.auth = replacement;
  state.beforePasswordSave = () => {
    saveRoutes({ ...readRoutingSettings().hosts, studio: other });
    throw Error("fixture disk failure");
  };
  await assert.rejects(edit(address, replacement), { code: "save_unconfirmed" });
  assert.equal(readRoutingSettings().hosts.studio, other);
  assert.equal(passwords.read().studio === synthetic, true);
  assert.equal(state.calls.length, 1);
});

test("the private SDK negotiates and saves with a real local owner in an isolated home", { timeout: 12_000 }, async t => {
  const { address, home, makeControls, readRoutingSettings, passwords } = await fixture(t);
  const { createClient } = await import("../../packages/client-ts/dist/index.js");
  const { socketTransport } = await import("../../packages/client-ts/dist/node.js");
  const stateDir = join(home, "state");
  const entry = fileURLToPath(new URL("../../engine/node/bin/rex-effort-engine", import.meta.url));
  const child = spawn(process.execPath, [entry, "serve", "--daemon"], {
    cwd: home,
    env: { HOME: home, PATH: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: stateDir },
    stdio: "ignore",
  });
  const closed = once(child, "close");
  const localClient = createClient({ connect: socketTransport(join(stateDir, "serve.sock")), retryMs: 20 });
  localClient.start();
  try {
    const result = await makeControls(localClient).apply({ kind: "edit", name: "studio", expectedUrl: old, url: address });
    assert.deepEqual(result, { changedHost: "studio", routes: [{ name: "studio", url: address }, { name: "spare", url: other }] });
    assert.deepEqual(readRoutingSettings().hosts, { studio: address, spare: other });
    assert.equal(statSync(join(home, "burst.json.lock")).isFile(), true);
    assert.equal(passwords.read().studio === synthetic, true);
  } finally {
    localClient.stop();
    child.kill("SIGTERM");
    await closed;
  }
});
