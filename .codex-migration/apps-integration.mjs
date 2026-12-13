import { checkedEdit, fileMap } from "./moves.mjs";

const [root] = process.argv.slice(2);
const { change } = fileMap(root);
const desktop = "apps/desktop/";
const wfTest = ".github/workflows/test.yml";
const runtimeInstall = "      - run: pnpm --dir engine/node install --frozen-lockfile\n";
const webInstall = "      - run: pnpm --dir apps/web install --frozen-lockfile\n";
const webTest = "      - run: pnpm --dir apps/web test\n";
const webType = "      - run: pnpm --dir apps/web typecheck\n";
const fromRoot = "        working-directory: .\n";

change(wfTest, text => {
  const desktopInstall = "      - run: pnpm --dir apps/desktop install --frozen-lockfile\n";
  let next = checkedEdit(text, desktopInstall, webInstall + desktopInstall, wfTest);
  const test = "      - run: pnpm --dir apps/desktop test\n";
  next = checkedEdit(next, test, test + webType + webTest, wfTest);
  return next;
});
for (const file of [".github/workflows/macos-preflight.yml", ".github/workflows/macos-release.yml"]) {
  change(file, text => checkedEdit(text, runtimeInstall + fromRoot,
    runtimeInstall + fromRoot + webInstall + fromRoot, file));
}

const watch = desktop + "scripts/build-watch.mjs";
change(watch, text => checkedEdit(text, 'watch("src", { recursive: true }, (_, file) => {\n  if (!String(file).startsWith("renderer")) restart = true;\n  clearTimeout(timer);\n  timer = setTimeout(build, 300);\n});',
  'function queueBuild(main) {\n  if (main) restart = true;\n  clearTimeout(timer);\n  timer = setTimeout(build, 300);\n}\nwatch("src", { recursive: true }, () => queueBuild(true));\nwatch("../web/src", { recursive: true }, () => queueBuild(false));\nwatch("../web/public", { recursive: true }, () => queueBuild(false));\nwatch("../web/index.html", () => queueBuild(false));\nwatch("../../engine/node/src", { recursive: true }, () => queueBuild(true));',
  "development watcher"));

change(desktop + "scripts/burst-launch.test.mjs", text => checkedEdit(text, 'const entry = join(root, "bin/rex-effort");',
  'const entry = process.env.EFFORT_BURST_ENGINE_ENTRY\n  ? resolve(process.env.EFFORT_BURST_ENGINE_ENTRY)\n  : join(root, "bin/rex-effort");', "benchmark engine entry"));

for (const doc of ["README.md", "CONTRIBUTING.md", "AGENTS.md", "docs/reference.md", "docs/macos-release.md", "docs/engine-command-inventory.md"]) {
  change(doc, text => text
    .replaceAll("mac-app/src/renderer/src/", "apps/web/src/")
    .replaceAll("mac-app/src/renderer/", "apps/web/")
    .replaceAll("mac-app/", "apps/desktop/")
    .replaceAll("--dir mac-app", "--dir apps/desktop")
    .replaceAll("cd mac-app", "cd apps/desktop")
    .replaceAll("in mac-app", "in apps/desktop")
    .replaceAll("\x60mac-app\x60", "\x60apps/desktop\x60")
    .replaceAll("pnpm --dir apps/desktop install --frozen-lockfile", "pnpm --dir apps/web install --frozen-lockfile\npnpm --dir apps/desktop install --frozen-lockfile"));
}
change("AGENTS.md", text => checkedEdit(text, "- \x60bin/rex-effort\x60 — entry point;", "- \x60bin/rex-effort\x60 — stable entry point to the client in \x60apps/cli/\x60;", "CLI layout"));
change("README.md", text => checkedEdit(text, "[Engine development](engine/node/README.md)",
  "Desktop, the CLI, and the browser live under \x60apps/desktop/\x60, \x60apps/cli/\x60, and \x60apps/web/\x60. Electron and the browser share the renderer in the web package. [Engine development](engine/node/README.md)", "app package roots"));
