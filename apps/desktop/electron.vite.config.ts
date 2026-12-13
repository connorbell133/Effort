import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import web from "../web/vite.config.ts";

export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ["electron-updater", "@effort/client-ts"] } } },
  // CommonJS: a sandboxed renderer only runs a CJS preload.
  preload: { build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: {
    ...web,
    build: {
      ...web.build,
      outDir: resolve("out/renderer"),
      emptyOutDir: true,
      rollupOptions: { ...web.build?.rollupOptions, input: resolve("../web/index.html") },
    },
  },
});
