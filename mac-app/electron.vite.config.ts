import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ["electron-updater"] } } },
  // CommonJS: a sandboxed renderer only runs a CJS preload.
  preload: { build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: {
    resolve: { alias: { "~": resolve("src/renderer/src") } },
    // electron-vite leaves the renderer unminified: 2.4 MB main chunk instead of about 1 MB, which a browser on the
    // tailnet downloads (the HTTP bridge serves this build).
    // The dictation worklet stays a file: the page's CSP (default-src 'self') refuses it as an inlined data: URL.
    build: { minify: true, assetsInlineLimit: (file: string) => (file.endsWith("Worklet.js") ? false : undefined) },
    plugins: [
      tanstackRouter({
        routesDirectory: resolve("src/renderer/src/routes"),
        generatedRouteTree: resolve("src/renderer/src/routeTree.gen.ts"),
      }),
      react(),
      tailwindcss(),
    ],
    // Own port, so it never takes another project's; ts.net so `tailscale serve` can reach it.
    // REX_EFFORT_DEV_PORT (or PORT) and REX_EFFORT_HTTP_PORT move both for a second dev app beside the human's.
    // /bridge goes to the main process's HTTP bridge, so a browser on the tailnet gets real data from the same origin.
    server: {
      port: Number(process.env.REX_EFFORT_DEV_PORT || process.env.PORT) || 5190,
      strictPort: true,
      allowedHosts: [".ts.net"],
      proxy: { "/bridge": `http://127.0.0.1:${Number(process.env.REX_EFFORT_HTTP_PORT) || 5199}` },
    },
  },
});
