import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defaultClientConditions, defineConfig, type Plugin } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { LAYER_ORDER, isEntrySheet, layerOf } from "./css-layers.mjs";
import { sharedRendererDependencies } from "./scripts/engine.mjs";

// @vitejs/plugin-react injects its Fast Refresh preamble as an INLINE
// <script type="module"> (see its transformIndexHtml — children, not src), and
// index.html ships `script-src 'self'`, which blocks exactly that. Without this
// relaxation the dev renderer dies on "@vitejs/plugin-react can't detect the
// preamble". `apply: "serve"` keeps the packaged build on the strict policy.
const devInlineScriptCsp: Plugin = {
  name: "dev-inline-script-csp",
  apply: "serve",
  transformIndexHtml: html =>
    html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';"),
};

const srcRoot = fileURLToPath(new URL("./src/", import.meta.url));
const cssLayers: Plugin = {
  name: "css-layers",
  enforce: "pre",
  transform(code, id) {
    if (id.includes("?") || !id.endsWith(".css") || isEntrySheet(id, code)) return;
    const layer = layerOf(id.startsWith(srcRoot) ? id.slice(srcRoot.length) : id);
    if (layer === null) return;
    // The order is restated in front of each wrapped sheet: the first @layer
    // statement the page sees fixes the order, and a vendor sheet may load
    // before styles.css does.
    return { code: `@layer ${LAYER_ORDER.join(", ")};\n@layer ${layer} {\n${code}\n}`, map: null };
  },
};

const APP_VERSION = JSON.parse(
  readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"),
).version as string;

export default defineConfig({
  root: "src",
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  // Vite 8's native (rolldown/notify) file watcher is silently dead on this
  // macOS (Darwin 27): edits were never re-transformed under node OR bun, so
  // HMR and even fresh page loads served stale modules until a restart —
  // the same rot behind the "@import'd CSS needs a restart" quirk. Polling
  // is the reliable fallback for renderer and imported workspace sources.
  // Revisit when a vite/rolldown release fixes fsevents on this OS.
  server: { watch: { usePolling: true, interval: 300 } },
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      // react-lang mounts OpenUI's inspector widget in development (and that
      // package loads more from a CDN). Never in Arden: the import resolves to
      // a module that fails, which react-lang ignores.
      {
        find: /^@openuidev\/devtools$/,
        replacement: fileURLToPath(new URL("./src/lib/openuiDevtoolsStub.ts", import.meta.url)),
      },
    ],
    // Setting `conditions` replaces Vite's defaults, so they are spread back in.
    conditions: ["arden-source", ...defaultClientConditions],
    // One copy of every package the renderer shares with the engine. The linked engine source would
    // otherwise pull the copy beside it: two Effect runtimes fail with "Not a valid effect", and two
    // zods do not accept each other's schemas. `just engine check` holds both sides to one version.
    dedupe: sharedRendererDependencies().map(({ name }) => name),
  },
  // Relative asset paths. Electron loads the packaged index.html via the
  // `file://` protocol, where the default absolute base (`/assets/...`)
  // resolves to the filesystem root instead of the app bundle —
  // resulting in a fully blank window on launch. `./` makes the script
  // and stylesheet refs relative to the html file location so they
  // resolve correctly inside the asar.
  base: "./",
  plugins: [
    // plugin-react 6 dropped its `babel`
    // option (passing one is silently ignored), so the compiler runs
    // through @rolldown/plugin-babel with the plugin's own preset.
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    cssLayers,
    devInlineScriptCsp,
  ],
  build: {
    outDir: "../dist/renderer",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./src/index.html", import.meta.url)),
        quickCapture: fileURLToPath(new URL("./src/quick-capture.html", import.meta.url)),
        handNote: fileURLToPath(new URL("./src/hand-note.html", import.meta.url)),
        notch: fileURLToPath(new URL("./src/notch.html", import.meta.url)),
      },
    },
  },
});
