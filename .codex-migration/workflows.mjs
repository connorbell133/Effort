import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [root, stage] = process.argv.slice(2);
if (!root || !["engine", "apps"].includes(stage)) throw Error("Usage: workflows.mjs WORKTREE engine|apps");

function edit(path, change) {
  const file = join(root, path);
  const before = readFileSync(file, "utf8");
  const after = change(before);
  if (after === before) throw Error("No changes in " + path);
  writeFileSync(file, after);
}

function replaceOnce(text, old, next, description) {
  if (text.split(old).length !== 2) throw Error("Missing or repeated " + description);
  return text.replace(old, next);
}

if (stage === "engine") {
  const install = "      - run: pnpm --dir engine/node install --frozen-lockfile\n";
  const fromRoot = install + "        working-directory: .\n";
  edit(".github/workflows/test.yml", text => {
    const jobs = `  standalone-engine:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with: { persist-credentials: false }
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4
        with: { node-version: 24 }
      - uses: pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa # v4
        with: { version: '10.26.2' }
${install}      - run: pnpm --dir engine/node typecheck
      - run: pnpm --dir engine/node test
      - run: pnpm --dir engine/node build
      - run: pnpm --dir engine/node smoke
`;
    const app = "      - run: pnpm --dir mac-app install --frozen-lockfile\n";
    const prepared = replaceOnce(text, app, install + app, "desktop install");
    return replaceOnce(prepared, "  release-scripts:\n", jobs + "  release-scripts:\n", "Linux jobs");
  });
  for (const path of [".github/workflows/macos-preflight.yml", ".github/workflows/macos-release.yml"]) {
    const app = "      - run: pnpm install --frozen-lockfile\n";
    edit(path, text => replaceOnce(text, app, fromRoot + app, "package install in " + path));
  }
}

if (stage === "apps") {
  const updatedPaths = [
    ".github/workflows/test.yml",
    ".github/workflows/macos-preflight.yml",
    ".github/workflows/macos-release.yml",
    ".github/scripts/macos_release.py",
    "tests/test_macos_preflight.py",
    "tests/test_prepare_macos_release.py",
  ];
  for (const path of updatedPaths) {
    edit(path, text => text.replaceAll("mac-app", "apps/desktop"));
  }
  edit("tests/test_license.py", text => text
    .replace("mac-app/src/renderer/src/components/ui/LICENSE-t3code", "apps/web/src/components/ui/LICENSE-t3code")
    .replace("mac-app/package.json", "apps/desktop/package.json"));
}
