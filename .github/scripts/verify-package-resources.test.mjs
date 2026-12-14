import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { verifyPackageResources } from "./verify-package-resources.mjs";

const revision = "a".repeat(40);
async function fixture(t) {
  const sandbox = await mkdtemp(join(tmpdir(), "effort-package-contents-"));
  const root = join(sandbox, "installed");
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const put = async (key, value, mode) => {
    const path = join(root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value, { mode });
  };
  return { sandbox, root, put };
}

test("browser evidence checks the script referenced by the installed page", async t => {
  const { root, put } = await fixture(t);
  await put("index.html", '<script type="module" src="./assets/entry-123.js"></script>');
  await assert.rejects(verifyPackageResources("web", revision, root), /Missing installed resource: assets\/entry-123\.js/);
  await put("assets/entry-123.js", "console.log('Effort')");
  assert.deepEqual(Object.keys((await verifyPackageResources("web", revision, root)).files), ["index.html", "assets/entry-123.js"]);
});

test("CLI evidence checks declared paths, SDK files, launch modes and link ownership", async t => {
  const { sandbox, root, put } = await fixture(t);
  await put("package.json", '{"version":"1.2.3"}');
  await put("cli-artifact.json", '{"format":1,"resources":["src","bin","node_modules/@effort/client-ts"]}');
  await put("src/commands.json", "{}");
  await put("bin/rex-effort", "entry", 0o755);
  await put("bin/rex-effort-read", "observer", 0o755);
  await put("node_modules/@effort/client-ts/dist/index.js", "export {}");
  const node = "node_modules/@effort/client-ts/dist/node.js";
  await assert.rejects(verifyPackageResources("cli", revision, root), /Missing installed resource: .*node\.js/);
  await writeFile(join(sandbox, "unowned.js"), "export {}");
  await symlink(join(sandbox, "unowned.js"), join(root, node));
  await assert.rejects(verifyPackageResources("cli", revision, root), /Installed resource escapes its package: .*node\.js/);
  await rm(join(root, node));
  await put(node, "export {}");
  const evidence = await verifyPackageResources("cli", revision, root);
  assert.deepEqual(evidence.versions, { cli: "1.2.3" });
  assert.equal(evidence.declared.cli.src, "directory");
  assert.match(evidence.files[node].sha256, /^[a-f0-9]{64}$/);
  await put("engine/node/private.ts", "export {}");
  await assert.rejects(verifyPackageResources("cli", revision, root), /Unexpected source or compatibility resource: engine/);
});
