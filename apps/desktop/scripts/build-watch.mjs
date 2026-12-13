// The built app, kept current: rebuilds out/ when src/ changes (about 1.5 s) and, with --run, runs it (Electron on the
// build, the bridge serving out/renderer at its HTTP port) and restarts it when the main process's code changed. A
// renderer change needs only a page reload. `pnpm live` = --run; `pnpm build:watch` beside an app you run yourself.
import { spawn } from "node:child_process";
import { watch } from "node:fs";

const runApp = process.argv.includes("--run");
const bin = (args, opts = {}) => spawn("pnpm", ["exec", "electron-vite", ...args], { stdio: "inherit", ...opts });
let app = null;
let building = false;
let again = false;
let restart = true; // main, preload or shared changed since the app started (true: not started yet)
let timer;

function start() {
  restart = false;
  // Its own process group, so stopping it takes Electron down with electron-vite.
  app = bin(["preview", "--skipBuild"], { detached: true });
  const mine = app;
  mine.on("exit", () => app === mine && (app = null));
}
const stop = () => new Promise((done) => {
  if (!app) return done();
  app.on("exit", done);
  try { process.kill(-app.pid, "SIGTERM"); } catch { done(); }
});

function build() {
  if (building) return void (again = true);
  building = true;
  const t = Date.now();
  bin(["build", "--logLevel", "warn"]).on("exit", async (code) => {
    console.log(`${new Date().toLocaleTimeString()} build ${code === 0 ? "ok" : `failed (${code}): the last good build is still served`} in ${Date.now() - t} ms`);
    building = false;
    if (again) return (again = false), build();
    if (runApp && code === 0 && (restart || !app)) await stop().then(start);
  });
}

// Implementation note: fs.watch recursive (macOS, Windows, Linux on Node 20+); tests and fixtures rebuild too, a build is cheap.
function queueBuild(main) {
  if (main) restart = true;
  clearTimeout(timer);
  timer = setTimeout(build, 300);
}
watch("src", { recursive: true }, () => queueBuild(true));
watch("../../packages/ui/src", { recursive: true }, () => queueBuild(false));
watch("../../packages/ui/public", { recursive: true }, () => queueBuild(false));
watch("renderer", { recursive: true }, () => queueBuild(false));
watch("../../engine/node/src", { recursive: true }, () => queueBuild(true));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stop().then(() => process.exit(0)));
build();
