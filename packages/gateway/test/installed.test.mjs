import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright-core");
const node = process.execPath;

async function until(ready, description) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await ready();
    if (result) return result;
    await delay(50);
  }
  throw Error("Timed out: " + description);
}

function child(cwd, env, entry, ...args) {
  const process = spawn(node, [entry, ...args], { cwd, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  process.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  return { process, exit: once(process, "close"), stderr: () => stderr };
}

async function stop(service) {
  if (service.process.exitCode === null && service.process.signalCode === null) service.process.kill();
  const kill = setTimeout(() => service.process.kill("SIGKILL"), 3000).unref();
  try { return await service.exit; } finally { clearTimeout(kill); }
}

test("installed gateway serves a browser Board, rejects private operations, and leaves the engine running", { timeout: 140_000 }, async () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "effort-installed-gateway-")));
  const engine = join(temp, "host"), gateway = join(temp, "gateway"), web = join(temp, "web");
  const tarballs = join(temp, "tarballs"), bin = join(temp, "bin"), repo = join(temp, "repo");
  const home = join(temp, "home"), state = join(temp, "state"), worktrees = join(temp, "worktrees");
  const socket = join(state, "serve.sock");
  const effort = "Baseline", lead = "block:lead", predecessor = "block:predecessor", sid = "session:fixture";
  const archived = "block:retired", archivedText = "Saved terminal line.";
  const archivedFile = join(state, effort, "retired.scrollback");
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH, HOME: home, TMPDIR: temp, SHELL: "/bin/sh",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(temp, "gitconfig"),
    REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, EFFORT_BURST_FIXTURE: temp,
    REX_EFFORT_BRIDGE_PASSWORD: "", ELECTRON_RUN_AS_NODE: "",
  };
  const isolatedExec = (command, args, cwd, environment = env, timeout) =>
    execFileSync(command, args, { cwd, env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout });

  let daemon, server, peer, browser, client;
  try {
    for (const directory of [gateway, tarballs, bin, repo, join(home, "efforts"), state, worktrees]) mkdirSync(directory, { recursive: true });
    cpSync(join(root, "engine/node/dist"), engine, { recursive: true });
    cpSync(join(root, "apps/web/dist"), web, { recursive: true });
    assert.ok(existsSync(join(engine, "engine-artifact.json")));
    assert.ok(existsSync(join(web, "index.html")));

    const hostRelease = JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8")).version;
    const pack = (packageRoot, packEnv = env) => {
      const cwd = join(root, packageRoot);
      const info = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
      isolatedExec("npm", ["pack", "--pack-destination", tarballs], cwd, packEnv);
      return join(tarballs, info.name.replace(/^@/, "").replace("/", "-") + "-" + info.version + ".tgz");
    };
    const sdkTar = pack("packages/client-ts");
    const gatewayTar = pack("packages/gateway", { ...env, EFFORT_GATEWAY_HOST_RELEASE: hostRelease });
    writeFileSync(join(gateway, "package.json"), '{"name":"isolated-gateway","private":true}\n');
    isolatedExec("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", sdkTar, gatewayTar], gateway);
    assert.equal(existsSync(join(gateway, "node_modules/electron")), false);
    assert.equal(existsSync(join(gateway, "node_modules/@effort/engine-node")), false);

    writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\nname=Fixture\nemail=fixture@example.invalid\n");
    isolatedExec("git", ["init", "-q", "-b", "main"], repo);
    isolatedExec("git", ["commit", "--allow-empty", "-qm", "fixture"], repo);
    isolatedExec("git", ["worktree", "add", "-qb", "predecessor", join(worktrees, "predecessor")], repo);
    writeFileSync(join(home, "efforts", effort + ".json"), JSON.stringify({
      session: effort, state: join(state, effort, "state.json"), orchestrator: "Lead", auto_detach: false, nudge_max: 0,
      burst: { default: "fixture", worktrees,
        agents: { fixture: { cmd: "fixture-harness", kind: "opencode" } },
        profiles: { fixture: { agent: "fixture", place: "worktree", until: "report", skills: [] } } },
    }));
    mkdirSync(join(state, effort));
    writeFileSync(archivedFile, "Older line.\n".repeat(401) + archivedText);
    writeFileSync(join(state, effort, "state.json"), JSON.stringify({ spawned: {
      [predecessor]: { name: "Predecessor", dir: join(worktrees, "predecessor"), kind: "opencode" },
    }, archived: { [archived]: { screen: archivedFile } } }));
    writeFileSync(join(temp, "rex.json"), JSON.stringify({ sid, ids: { Lead: lead, Predecessor: predecessor } }));
    writeFileSync(join(temp, "blocks.json"), JSON.stringify(Object.fromEntries([
      [lead, "Lead", repo], [predecessor, "Predecessor", join(worktrees, "predecessor")],
    ].map(([id, label, cwd]) => [id, {
      block: { block_id: id, label, creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "opencode", state: "working" }] },
      process: { foreground: { cwd, name: "fixture-harness" } },
    }]))));
    writeFileSync(join(temp, "events.jsonl"), "");
    const rexFixture = readFileSync(join(root, "apps/desktop/scripts/fixtures/burst-rex.cjs"), "utf8");
    writeFileSync(join(bin, "rex"), "#!" + node + "\n" + rexFixture, { mode: 0o700 });

    const engineCli = join(engine, "bin/rex-effort");
    daemon = child(repo, env, join(engine, "bin/rex-effort-engine"), "serve", "--daemon");
    await until(() => existsSync(socket), "engine socket");
    const launcher = join(gateway, "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs");
    const selected = { ...env, REX_EFFORT_GATEWAY_ENTRY: launcher, REX_EFFORT_ENGINE_SOCKET: socket,
      REX_EFFORT_WEB_ROOT: web, REX_EFFORT_HTTP_PORT: "0" };
    const password = isolatedExec(node, [engineCli, "serve", "--password", "show"], gateway, selected).trim();
    assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
    assert.match(password, /^[A-Za-z0-9_-]{20,}$/);
    for (const flags of [["--password", "reset", "--help"], ["--http", "--help"]]) {
      const help = isolatedExec(node, [engineCli, "serve", ...flags], gateway, selected, 5000);
      assert.match(help, /usage: rex-effort serve/);
    }
    assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
    assert.throws(() => isolatedExec(node, [engineCli, "serve", "--password", "reset", "--unknown"],
      gateway, selected, 5000), { status: 1 });
    assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
    if (process.platform !== "darwin") {
      for (const flags of [["--install"], ["--uninstall"]]) {
        assert.throws(() => isolatedExec(node, [engineCli, "serve", "--http", ...flags], gateway, selected, 5000),
          error => error.status === 1 && error.stderr.includes("launchd requires macOS"));
      }
    }
    const portOf = service => until(() => /Effort bridge on http:\/\/127\.0\.0\.1:(\d+)/.exec(service.stderr())?.[1], "gateway port");
    const peerHome = join(temp, "peer-home");
    const peerPassword = "independent-fixture-peer";
    peer = child(gateway, { ...env, REX_EFFORT_HOME: peerHome, REX_EFFORT_BRIDGE_PASSWORD: peerPassword }, launcher,
      "--socket", socket, "--port", "0");
    const peerUrl = "http://127.0.0.1:" + await portOf(peer);
    writeFileSync(join(home, "burst.json"), JSON.stringify({ hosts: { studio: peerUrl } }));
    writeFileSync(join(home, "host-passwords.json"), JSON.stringify({ studio: peerPassword }), { mode: 0o600 });
    server = child(gateway, selected, engineCli, "serve", "--http");
    const port = await portOf(server);
    const url = "http://127.0.0.1:" + port;
    const auth = { authorization: "Bearer " + password };
    const data = args => ({ method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(args) });
    assert.equal((await fetch(url + "/bridge/board", { ...data([effort]), headers: { "content-type": "application/json" } })).status, 401);
    const info = await (await fetch(url + "/bridge/info", { headers: auth })).json();
    assert.ok(info.methods.includes("operationLookup"));
    assert.equal(info.version, hostRelease);
    assert.equal(info.artifactVersion, JSON.parse(readFileSync(join(root, "packages/gateway/package.json"), "utf8")).version);
    for (const name of ["requestEngine", "linear-credential-changed", "saveLinearKey", "dictate", "file"]) {
      assert.equal(info.methods.includes(name), false);
      assert.equal((await fetch(url + "/bridge/" + name, data([]))).status, 404);
    }
    await until(async () => {
      const res = await fetch(url + "/bridge/board", data([effort]));
      if (res.status === 202) return false;
      assert.equal(res.status, 200, await res.text());
      return true;
    }, "gateway Board");
    await until(async () => {
      const response = await fetch(url + "/bridge/board", data([effort + "@studio"]));
      if (response.status === 202 || response.status === 500) return false;
      assert.equal(response.status, 200);
      const board = await response.json();
      assert.equal(board.name, effort + "@studio");
      assert.equal(board.host, "studio");
      return true;
    }, "authenticated Board from the named peer");
    for (const block of [archived, archived + "@studio"]) {
      const capture = await fetch(url + "/bridge/capture", data([block]));
      assert.equal(capture.status, 200);
      const lines = (await capture.json()).split("\n");
      assert.equal(lines.length, 400);
      assert.equal(lines.at(-1), archivedText);
    }
    assert.equal((await fetch(url + "/bridge/capture", data([archivedFile]))).status, 500);

    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
    const context = await browser.newContext();
    const login = await context.request.post(url + "/bridge/login", { data: [password] });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    await page.goto(url + "/local/" + effort + "/");
    await page.getByRole("main").getByRole("link", { name: "Predecessor", exact: true }).waitFor();
    await page.evaluate(() => {
      window.gatewayProof = { ready: false, patches: [] };
      const stream = new EventSource("/bridge/events");
      stream.onopen = () => { window.gatewayProof.ready = true; };
      stream.onmessage = event => {
        const payload = JSON.parse(event.data);
        if (payload.patch) window.gatewayProof.patches.push(payload.patch);
      };
    });
    await page.waitForFunction(() => window.gatewayProof.ready);
    const requestId = "isolated-gateway-proof";
    const receipt = await fetch(url + "/bridge/burst", data([effort, { profile: "fixture", name: "Queued", task: "Verify the installed gateway", after: predecessor, requestId }]));
    assert.equal(receipt.status, 200);
    const result = await receipt.json();
    assert.equal(result.phase, "queued", JSON.stringify(result));
    await page.waitForFunction(name => [name, name + "@studio"].every(id =>
      window.gatewayProof.patches.some(patch => patch.effort === id)), effort);
    await page.locator('[data-checkout-plan="queued"]').getByText("Queued", { exact: true }).first().waitFor();
    await context.close();
    assert.deepEqual(await stop(server), [0, null]);
    server = undefined;
    assert.deepEqual(await stop(peer), [0, null]);
    peer = undefined;

    const gatewayRequire = createRequire(join(gateway, "package.json"));
    const { createClient } = await import(pathToFileURL(gatewayRequire.resolve("@effort/client-ts")).href);
    const { socketTransport } = await import(pathToFileURL(gatewayRequire.resolve("@effort/client-ts/node")).href);
    client = createClient({ connect: socketTransport(socket) });
    client.start();
    await until(() => client.ready("operation.lookup"), "engine lookup after gateway shutdown");
    const lookup = await client.requestEngine("operation.lookup", { effort, requestId });
    assert.equal(lookup?.result.phase, "queued");
    assert.equal(lookup?.result.requestId, requestId);
    console.log("Installed Browser Board, authenticated named routes, and engine lookup after gateway exit verified.");
  } catch (error) {
    console.error({ daemon: daemon?.stderr(), gateway: server?.stderr(), peer: peer?.stderr() });
    throw error;
  } finally {
    client?.stop();
    await browser?.close();
    if (server) await stop(server);
    if (peer) await stop(peer);
    if (daemon) await stop(daemon);
    rmSync(temp, { recursive: true, force: true });
  }
});
