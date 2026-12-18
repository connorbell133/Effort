import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { test } from "node:test";
import { keychainStore } from "./linearKeychain.ts";
import { openSetupTerminal, setupTerminalScript } from "./setupTerminal.ts";
import { actionReceipt, createSetupActionAdapter } from "./setupActionAdapter.ts";

const frames = JSON.parse(await readFile(new URL("../../../../tests/fixtures/rune/settings/setup-action-receipts.json", import.meta.url), "utf8"));
const key = "synthetic-action-key-no-record";
const prior = "synthetic-prior-key";
const request = (id: number, op: string) => ({ id, op, protocol: 1 });
const viewer = () => Response.json({ data: { viewer: { id: "synthetic-viewer" } } });
let fixtureId = 0;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  let stored: string | undefined = prior;
  const behavior = {
    fetch: async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => viewer(),
    writeMatches: true,
    removeMatches: true,
    readback: async () => {},
    lock: true,
    open: async (_file: string) => "",
    harness: "codex",
    terminalIdentity: "fixture-profile-one",
    refresh: async () => true,
  };
  const calls: string[] = [];
  const store = keychainStore("fixture.keychain", `setup-action-fixture-${++fixtureId}`, "darwin", async (args, stdin) => {
    assert.ok(!args.join(" ").includes(key));
    assert.ok(!args.join(" ").includes(Buffer.from(key).toString("hex")));
    switch (args[0]) {
      case "-i":
        calls.push("write");
        assert.match(stdin!, /add-generic-password -U .*app.rex-effort.linear.* -X /);
        assert.ok(stdin!.includes(Buffer.from(key).toString("hex")));
        if (behavior.writeMatches) stored = key;
        return { code: 0, out: "" };
      case "delete-generic-password":
        calls.push("delete");
        if (behavior.removeMatches) stored = undefined;
        return { code: 0, out: "" };
      case "find-generic-password":
        calls.push("readback");
        await behavior.readback();
        return stored === undefined ? { code: 44, out: "" } : { code: 0, out: stored + "\n" };
      default:
        assert.fail("unexpected synthetic Keychain operation");
    }
  });
  const adapter = createSetupActionAdapter({
    identity: (input, init) => {
      calls.push("identity");
      assert.equal(input, "https://api.linear.app/graphql");
      assert.equal(init?.redirect, "error");
      assert.deepEqual(JSON.parse(String(init?.body)), { query: "{viewer{id}}" });
      return behavior.fetch(input, init);
    },
    store,
    async withCredentialLock(operation) {
      calls.push("lock");
      if (!behavior.lock) throw new Error(key);
      try { await operation(); } finally { calls.push("unlock"); }
    },
    owner: {
      refreshCredential: (...args) => {
        assert.deepEqual(args, []);
        calls.push("owner-refresh");
        return behavior.refresh();
      },
      setupChanged: (...args) => {
        assert.deepEqual(args, []);
        calls.push("setup-changed");
      },
    },
    terminal: {
      context: () => ({ harness: behavior.harness, root: "/fixture/repo", home: "/fixture/home", host: "github.example", identity: behavior.terminalIdentity }),
      openPreview: action => openSetupTerminal(action, async file => {
        calls.push("terminal-open");
        return behavior.open(file);
      }),
    },
  });
  return { adapter, calls, behavior, stored: () => stored };
}

test("only a negotiated explicit local action can call identity, Keychain, owner, or Terminal", async () => {
  const { adapter, calls } = fixture();
  assert.deepEqual(await adapter.activate(request(1, "linear.save"), key), { id: 1, error: "not-negotiated" });
  const hello = actionReceipt(await adapter.receive(request(1, "hello")));
  assert.match(hello, /^@effort-setup-action /);
  assert.doesNotMatch(hello, /"github"/);
  for (const op of ["linear.status", "linear.save", "linear.remove", "linear.refresh", "terminal.preview", "terminal.open"]) {
    const extras = op === "terminal.preview" ? { action: "rex" } : op === "terminal.open" ? { preview: 1 } : {};
    assert.deepEqual(await adapter.receive({ ...request(2, op), ...extras }), { id: 2, error: "activation-required" });
  }
  assert.deepEqual(await adapter.activate({ ...request(2, "linear.save"), candidate: key }), { id: 2, error: "invalid-request" });
  assert.deepEqual(await adapter.activate({ ...request(2, "linear.save"), protocol: 2 }, key), { id: 2, error: "unsupported-version" });
  assert.deepEqual(await adapter.activate(request(Number.MAX_SAFE_INTEGER + 1, "linear.save"), key), { id: null, error: "invalid-request" });
  assert.deepEqual(await adapter.activate(request(2, "github")), { id: 2, error: "unsupported-operation" });
  assert.equal(calls.length, 0);
});

test("confirmed storage refreshes the owner without a secret and retries without another write", async () => {
  const { adapter, calls, behavior, stored } = fixture();
  await adapter.receive(request(1, "hello"));
  behavior.refresh = async () => { throw new Error(key); };
  assert.equal(actionReceipt(await adapter.activate(request(2, "linear.save"), key)), frames.savedPending);
  assert.equal(stored(), key);
  assert.deepEqual(calls, ["lock", "identity", "write", "readback", "unlock", "owner-refresh", "setup-changed"]);
  assert.deepEqual(await adapter.activate(request(2, "linear.save"), key), { id: 2, error: "stale-request" });
  behavior.refresh = async () => true;
  assert.equal(actionReceipt(await adapter.activate(request(3, "linear.refresh"))), frames.refreshed);
  assert.deepEqual(calls.slice(7), ["owner-refresh"]);
  assert.equal(actionReceipt(await adapter.activate(request(4, "linear.remove"))), frames.removed);
  assert.equal(stored(), undefined);
  assert.deepEqual(calls.slice(8), ["lock", "delete", "readback", "unlock", "owner-refresh", "setup-changed"]);
});

test("invalid identity and failed write or removal readback preserve the prior item and emit no owner refresh", async () => {
  const { adapter, calls, behavior, stored } = fixture();
  await adapter.receive(request(1, "hello"));
  behavior.fetch = async () => Response.json({ errors: [{ message: key }], data: { viewer: { id: "fixture" } } });
  assert.equal(actionReceipt(await adapter.activate(request(2, "linear.save"), key)), frames.rejected);
  behavior.fetch = async () => viewer();
  assert.deepEqual(await adapter.activate(request(3, "linear.save"), "invalid space"), { id: 3, error: "identity-rejected" });
  behavior.writeMatches = false;
  assert.deepEqual(await adapter.activate(request(4, "linear.save"), key), { id: 4, error: "change-unverified" });
  behavior.removeMatches = false;
  assert.deepEqual(await adapter.activate(request(5, "linear.remove")), { id: 5, error: "change-unverified" });
  assert.equal(stored(), prior);
  assert.equal(calls.filter(call => call === "identity").length, 2);
  assert.equal(calls.filter(call => call === "write").length, 1);
  assert.equal(calls.filter(call => call === "readback").length, 2);
  assert.ok(!calls.some(call => call.startsWith("owner") || call === "setup-changed"));
  behavior.writeMatches = true;
  assert.deepEqual(await adapter.activate(request(6, "linear.save"), key), { id: 6, ok: { state: "saved", refreshPending: false } });
});

test("cancelling before write discards a late identity response and serializes retry", async () => {
  const { adapter, calls, behavior, stored } = fixture();
  await adapter.receive(request(1, "hello"));
  const late = deferred<Response>();
  behavior.fetch = async () => late.promise;
  const first = adapter.activate(request(2, "linear.save"), key);
  adapter.cancel(2);
  assert.deepEqual(await adapter.activate(request(3, "linear.remove")), { id: 3, error: "busy" });
  late.resolve(viewer());
  assert.deepEqual(await first, { id: 2, error: "cancelled" });
  assert.equal(stored(), prior);
  assert.ok(!calls.includes("write"));
  behavior.fetch = async () => viewer();
  assert.deepEqual(await adapter.activate(request(4, "linear.save"), key), { id: 4, ok: { state: "saved", refreshPending: false } });
});

test("lock failure is redacted, and a confirmed write holds the action slot through readback", async () => {
  const { adapter, calls, behavior, stored } = fixture();
  await adapter.receive(request(1, "hello"));
  behavior.lock = false;
  assert.deepEqual(await adapter.activate(request(2, "linear.save"), key), { id: 2, error: "change-unverified" });
  assert.deepEqual(calls, ["lock"]);
  assert.equal(stored(), prior);

  behavior.lock = true;
  const arrived = deferred<void>();
  const readback = deferred<void>();
  behavior.readback = () => {
    arrived.resolve();
    return readback.promise;
  };
  const save = adapter.activate(request(3, "linear.save"), key);
  await arrived.promise;
  adapter.cancel(3);
  try {
    assert.deepEqual(await adapter.activate(request(4, "linear.remove")), { id: 4, error: "busy" });
    assert.ok(!calls.includes("owner-refresh"));
  } finally { readback.resolve(); }
  assert.deepEqual(await save, { id: 3, ok: { state: "saved", refreshPending: false } });
  assert.deepEqual(calls.slice(-4), ["readback", "unlock", "owner-refresh", "setup-changed"]);
});

test("Terminal resolves once, requires its preview, and cleans up a failed synthetic opener", async () => {
  const { adapter, calls, behavior } = fixture();
  await adapter.receive(request(1, "hello"));
  assert.deepEqual(await adapter.activate({ ...request(2, "terminal.open"), preview: 1 }), { id: 2, error: "preview-required" });
  assert.deepEqual(await adapter.activate({ ...request(3, "terminal.preview"), action: "rex; whoami" }), { id: 3, error: "unsupported-action" });
  let commandFile: string | undefined;
  let verifiedCommand = false;
  behavior.open = async file => {
    commandFile = file;
    assert.equal((await stat(file)).mode & 0o777, 0o700);
    assert.equal(basename(file), "Effort setup.command");
    assert.match(await readFile(file, "utf8"), /codex login/);
    verifiedCommand = true;
    return key; // the native failure string must never enter the receipt
  };
  assert.deepEqual(await adapter.activate({ ...request(4, "terminal.preview"), action: "harness-auth" }), { id: 4, ok: { state: "preview-ready" } });
  const inspected = adapter.terminalPreview(4)!;
  assert.equal(inspected.command, "codex login");
  assert.deepEqual(await adapter.activate({ ...request(5, "terminal.open"), preview: 4 }), { id: 5, error: "terminal-unavailable" });
  assert.ok(verifiedCommand);
  await assert.rejects(stat(dirname(commandFile!)), { code: "ENOENT" });
  assert.deepEqual(await adapter.activate({ ...request(6, "terminal.open"), preview: 4 }), { id: 6, error: "preview-required" });
  assert.deepEqual(calls, ["terminal-open"]);
});

test("auth and skills previews refuse changed harness or same-kind owner identity", async () => {
  const { adapter, behavior, calls } = fixture();
  await adapter.receive(request(1, "hello"));
  assert.deepEqual(await adapter.activate({ ...request(2, "terminal.preview"), action: "harness-auth" }), { id: 2, ok: { state: "preview-ready" } });
  behavior.harness = "claude";
  assert.deepEqual(await adapter.activate({ ...request(3, "terminal.open"), preview: 2 }), { id: 3, error: "preview-required" });
  assert.deepEqual(await adapter.activate({ ...request(4, "terminal.preview"), action: "skills" }), { id: 4, ok: { state: "preview-ready" } });
  behavior.terminalIdentity = "fixture-profile-two";
  assert.deepEqual(await adapter.activate({ ...request(5, "terminal.open"), preview: 4 }), { id: 5, error: "preview-required" });
  assert.deepEqual(calls, []);
});

test("a successful fake Terminal open writes the canonical Enter-gated script without running it", async () => {
  const { adapter, behavior, calls } = fixture();
  await adapter.receive(request(1, "hello"));
  await adapter.activate({ ...request(2, "terminal.preview"), action: "github-auth" });
  const expected = setupTerminalScript(adapter.terminalPreview(2)!);
  let commandFile: string | undefined;
  behavior.open = async file => {
    commandFile = file;
    assert.equal(await readFile(file, "utf8"), expected);
    assert.match(expected, /IFS= read -r reply \|\| exit\n\[ -z "\$reply" \] \|\| exit\n\(\nset -e\ngh auth login/);
    return "";
  };
  try {
    assert.equal(actionReceipt(await adapter.activate({ ...request(3, "terminal.open"), preview: 2 })), frames.opened);
    assert.deepEqual(calls, ["terminal-open"]);
  } finally {
    if (commandFile) {
      await rm(commandFile);
      await rm(dirname(commandFile), { recursive: true });
    }
  }
});

test("explicit status projects only the local source and verified identity", async () => {
  const { adapter, calls, behavior } = fixture();
  await adapter.receive(request(1, "hello"));
  assert.equal(calls.length, 0);
  const ready = await adapter.activate(request(2, "linear.status"));
  assert.deepEqual(ready, { id: 2, ok: { state: "linear-status", source: "saved", identity: "ready" } });
  assert.deepEqual(calls, ["readback", "identity"]);
  behavior.fetch = async () => Response.json({ errors: [{ message: prior }] });
  const rejected = actionReceipt(await adapter.activate(request(3, "linear.status")));
  assert.match(rejected, /"identity":"attention"/);
  assert.ok(!rejected.includes(prior));
  assert.ok(!calls.includes("write") && !calls.includes("owner-refresh"));
});

test("private stream negotiates, separates the synthetic candidate and never returns it", async () => {
  const { PassThrough } = await import("node:stream");
  const { createInterface } = await import("node:readline");
  const { serveSetupActions } = await import("./setupActionHelper.ts");
  const { adapter, calls, behavior, stored } = fixture();
  behavior.open = async file => {
    assert.match(await readFile(file, "utf8"), /Press Enter to run these commands/);
    await rm(dirname(file), { recursive: true });
    return "";
  };
  const input = new PassThrough(), output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const serving = serveSetupActions(adapter, input, output);
  async function send(header: object, candidate?: string) {
    input.write(JSON.stringify(header) + "\n");
    if (candidate !== undefined) {
      input.write(candidate.slice(0, 4));
      input.write(candidate.slice(4) + "\n");
    }
    const { value } = await lines.next();
    assert.ok(typeof value === "string" && value.startsWith("@effort-setup-action "));
    assert.ok(!value.includes(key) && !value.includes(prior));
    return JSON.parse(value.slice("@effort-setup-action ".length));
  }
  try {
    assert.equal((await send(request(1, "hello"))).ok.protocol, 1);
    assert.equal(calls.length, 0);
    assert.equal((await send(request(2, "linear.save"), "a".repeat(4097))).error, "identity-rejected");
    assert.ok(!calls.includes("identity"));
    assert.equal((await send(request(3, "linear.save"), key)).ok.state, "saved");
    assert.equal(stored(), key);
    assert.equal((await send({ ...request(4, "terminal.preview"), action: "github-auth" })).ok.state, "preview-ready");
    assert.ok(!calls.includes("terminal-open"));
    assert.equal((await send({ ...request(5, "terminal.open"), preview: 4 })).ok.state, "opened");
    assert.equal((await send({ ...request(6, "terminal.open"), preview: 4 })).error, "preview-required");
    assert.equal((await send(request(7, "linear.remove"))).ok.state, "removed");
    assert.equal(stored(), undefined);
    assert.equal(calls.filter(call => call === "terminal-open").length, 1);
    assert.equal(calls.filter(call => call === "owner-refresh").length, 2);
  } finally {
    input.end();
    await serving;
    output.end();
  }
});
