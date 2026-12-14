import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { stageWebInputs } from "./build-isolated.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "effort-web-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const stage = join(root, "stage");
  const packagePaths = ["packages/client-ts", "packages/ui", "apps/web"];
  function write(path, content = "") {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  }
  function webDependencies(devDependencies) {
    write("apps/web/package.json", JSON.stringify({ name: "@effort/web", devDependencies }));
  }
  for (const path of packagePaths) {
    write(path + "/package.json", JSON.stringify({ name: "@effort/" + path.split("/").at(-1) }));
    write(path + "/pnpm-lock.yaml");
    write(path + "/tsconfig.json");
    write(path + "/src/main.ts");
  }
  for (const path of ["packages/client-ts/LICENSE", "packages/client-ts/README.md", "packages/ui/public/icon.svg", "apps/web/index.html", "apps/web/vite.config.ts"]) {
    write(path);
  }
  webDependencies({ "@effort/ui": "link:../../packages/ui" });
  return { root, repo, stage, write, webDependencies };
}

test("stages only declared roots and accepts their declared local dependency", t => {
  const { repo, stage, write } = fixture(t);
  write("packages/private/package.json", '{"name":"@effort/private"}');
  stageWebInputs(repo, stage);
  assert.equal(JSON.parse(readFileSync(join(stage, "apps/web/package.json"), "utf8")).devDependencies["@effort/ui"], "link:../../packages/ui");
  assert.ok(!existsSync(join(stage, "packages/private")));
});

test("rejects a link that reaches outside both the package and isolated stage", t => {
  const { root, repo, stage } = fixture(t);
  const external = join(root, "external.svg");
  writeFileSync(external, "outside");
  symlinkSync(external, join(repo, "packages/ui/public/leak.svg"));
  assert.throws(() => stageWebInputs(repo, stage), /Non-portable isolated web input: .*public[/\\]leak\.svg/);
  assert.ok(!existsSync(join(stage, "packages/ui/public/leak.svg")));
});

test("rejects a symlink in the parent of a declared package root", t => {
  const { root, repo, stage } = fixture(t);
  const external = join(root, "packages");
  renameSync(join(repo, "packages"), external);
  symlinkSync(external, join(repo, "packages"), "dir");
  assert.throws(() => stageWebInputs(repo, stage), /Symlink in isolated web package path: packages\/client-ts/);
});

test("rejects nested package manifests in a declared source tree", t => {
  const { repo, stage, write } = fixture(t);
  write("packages/ui/src/extra/package.json", '{"name":"@effort/extra"}');
  assert.throws(() => stageWebInputs(repo, stage), /Undeclared package in isolated web input: .*extra[/\\]package\.json/);
});

test("rejects a local dependency whose target is outside the declared package roots", t => {
  const { repo, stage, write, webDependencies } = fixture(t);
  write("packages/private/package.json", '{"name":"@effort/private"}');
  webDependencies({ "@effort/private": "link:../../packages/private" });
  assert.throws(() => stageWebInputs(repo, stage), /Undeclared local package in apps\/web: @effort\/private/);
});
