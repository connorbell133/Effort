import assert from "node:assert/strict";
import { test } from "node:test";

// `rex-effort serve --http` runs these modules by Node alone: an Electron import anywhere in what they load would
// make a host need the desktop app again.
test("the bridge's handlers load with no Electron", async () => {
  const [{ handlers, httpHandlers }, { startBridge, bridgePort }, { httpCommand }] = await Promise.all([
    import("./handlers.ts"),
    import("./bridgeServer.ts"),
    import("./headless.ts"),
  ]);
  assert.equal(typeof startBridge, "function");
  assert.equal(typeof httpCommand, "function");
  assert.equal(bridgePort(), Number(process.env.REX_EFFORT_HTTP_PORT) || 5199);
  // Over HTTP nothing that needs the desktop is offered: no Keychain writes, no Terminal window.
  const offered = Object.keys(httpHandlers(handlers));
  for (const name of ["portfolio", "board", "send", "burst", "setupStatus"]) assert.ok(offered.includes(name), name);
  for (const name of ["saveLinearKey", "removeLinearKey", "openSetupTerminal"]) assert.ok(!offered.includes(name), name);
  await assert.rejects(() => handlers.openSetupTerminal("codex-install"), /desktop app/);
});

test("checkout actions: only the commands this CLI's commands.json has, refused before Rex is asked", async () => {
  const { handlers } = await import("./handlers.ts");
  const commands = Object.keys((await import("../engine/commands.json", { with: { type: "json" } })).default);
  const offered = await handlers.checkoutActions("fixture");
  for (const id of offered) assert.ok(commands.includes(id), id);
  await assert.rejects(() => handlers.checkoutAction("fixture", "sweep", "/r"), /not a checkout command/);
  await assert.rejects(() => handlers.checkoutActions("-e"), /a name, not a path/);
});

test("the app path and version are read without Electron", async () => {
  const { appPath, appVersion, setAppPath } = await import("./appPath.ts");
  assert.match(appPath(), /mac-app$/);
  assert.match(appVersion(), /^\d+\.\d+\.\d+/);
  setAppPath("/nowhere");
  assert.equal(appVersion(), "unknown");
  setAppPath(undefined);
  assert.match(appPath(), /mac-app$/);
});
