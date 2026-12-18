// Packages the private one-shot desktop helper beside Rune's other installed helpers.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!process.argv[2]) throw Error("Usage: node bundle.mjs OUT_DIR");
const desktop = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url));
const vite = dirname(desktop.resolve("vite/package.json"));
const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);
await build({
  configFile: false,
  logLevel: "warn",
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: fileURLToPath(new URL("main.ts", import.meta.url)),
    outDir: resolve(process.argv[2]),
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rollupOptions: { output: { format: "es", entryFileNames: "bridge.mjs", codeSplitting: false } },
  },
});
