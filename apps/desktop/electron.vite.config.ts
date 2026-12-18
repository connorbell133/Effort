import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const ui = dirname(fileURLToPath(import.meta.resolve("@effort/ui")));

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: ["electron-updater", "@effort/client-ts", "@effort/gateway", "@effort/ui"] },
      // Private helpers the native client runs with the installed desktop's runtime.
      rollupOptions: { input: {
        index: resolve("src/main/index.ts"),
        "dictate-helper": resolve("src/main/dictateHelperMain.ts"),
        "setup-read-helper": resolve("src/main/setupReadHelperMain.ts"),
        "setup-action-helper": resolve("src/main/setupActionHelperMain.ts"),
      } },
    },
    plugins: [{
      // The installed main process has no workspace link to UI source.
      name: "bundle-native-ui-contracts",
      generateBundle(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== "chunk") continue;
          for (const id of [...output.imports, ...output.dynamicImports]) {
            if (id === "@effort/ui" || id.startsWith("@effort/ui/"))
              this.error(`${output.fileName} still imports ${id} at runtime`);
          }
        }
      },
    }],
  },
  // CommonJS: a sandboxed renderer only runs a CJS preload.
  preload: { build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: {
    root: resolve("renderer"),
    base: "./",
    publicDir: resolve(ui, "../public"),
    server: { fs: { allow: [resolve(ui, ".."), resolve(".")] } },
    plugins: [
      tanstackRouter({
        routesDirectory: resolve(ui, "routes"),
        generatedRouteTree: resolve(ui, "routeTree.gen.ts"),
      }),
      react(),
      tailwindcss(),
    ],
    build: {
      minify: true, assetsInlineLimit: (file: string) => (file.endsWith("Worklet.js") ? false : undefined),
      outDir: resolve("out/renderer"),
      emptyOutDir: true,
      rollupOptions: { input: resolve("renderer/index.html") },
    },
  },
});
