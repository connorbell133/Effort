// Bundles the terminal helper for the preview (package.sh): bridge.mjs with the client SDK, the Rex transport,
// undici and Ghostty's headless build in one ES module, with Ghostty's wasm and notices beside it. The installed
// Effort app's runtime runs it (src/engine/installed.rs, terminal_helper).
// Usage: node rune/scripts/terminal/bundle.mjs OUT_DIR   (after apps/desktop's install and build:client)
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const out = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw Error("Usage: node bundle.mjs OUT_DIR");
const desktop = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url));
const vite = dirname(desktop.resolve("vite/package.json"));
const gespenst = dirname(desktop.resolve("@gespenst/core/package.json"));
const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);

await build({
  configFile: false,
  logLevel: "warn",
  resolve: { alias: { "@gespenst/core/headless": join(gespenst, "dist/core.js") } },
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: fileURLToPath(new URL("bridge.mjs", import.meta.url)),
    outDir: out,
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rollupOptions: { output: { format: "es", entryFileNames: "bridge.mjs", codeSplitting: false } },
  },
});
await mkdir(out, { recursive: true });
for (const file of ["dist/ghostty-vt.wasm", "dist/ghostty-callbacks.wasm", "LICENSE", "THIRD_PARTY_NOTICES.md"])
  await copyFile(join(gespenst, file), join(out, file.replace("dist/", "").replace(/^(LICENSE|THIRD)/, "gespenst-$1")));
