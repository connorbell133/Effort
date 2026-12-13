import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { test } from "node:test";

for (const output of ["../out/renderer/", "../../web/dist/"]) {
  test(output + " serves relative scripts, preview, icons and the external worklet", () => {
    const root = new URL(output, import.meta.url);
    const read = name => readFileSync(new URL(name, root), "utf8");
    const index = read("index.html");
    const resources = Array.from(index.matchAll(/(?:src|href)="([^"]+)"/g), match => match[1]);
    assert.ok(resources.some(path => path.endsWith(".js")));
    for (const path of [...resources, "artifact-preview.html", ...JSON.parse(read("manifest.webmanifest")).icons.map(icon => icon.src)]) {
      const asset = new URL(path, root);
      assert.ok(asset.href.startsWith(root.href), path);
      assert.ok(statSync(asset).size > 0, path);
    }
    assert.ok(readdirSync(new URL("assets/", root)).some(name => /^dictationWorklet.*\.js$/.test(name)));
  });
}
