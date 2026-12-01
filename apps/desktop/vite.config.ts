import { fileURLToPath } from "node:url";
import { defaultClientConditions, defineConfig, type Plugin } from "vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { LAYER_ORDER, isEntrySheet, layerOf } from "./css-layers.mjs";
import { sharedRendererDependencies } from "./scripts/engine.mjs";
import { readJsonFileSync } from "../../tooling/json-edge.mjs"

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
    const restatedLayerOrder = `@layer ${LAYER_ORDER.join(", ")};`;
    return { code: `${restatedLayerOrder}\n@layer ${layer} {\n${code}\n}`, map: null };
  },
};

const pollingWatchWhileNativeWatcherIsDead = { usePolling: true, interval: 300 };

const APP_VERSION = readJsonFileSync(fileURLToPath(new URL("./package.json", import.meta.url))).version as string;

const fileProtocolRelativeBase = "./";

export default defineConfig({
  root: "src",
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  server: { watch: pollingWatchWhileNativeWatcherIsDead },
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      {
        find: /^@openuidev\/devtools$/,
        replacement: fileURLToPath(new URL("./src/lib/openuiDevtoolsStub.ts", import.meta.url)),
      },
    ],
    conditions: ["arden-source", ...defaultClientConditions],
    dedupe: sharedRendererDependencies(),
  },
  base: fileProtocolRelativeBase,
  plugins: [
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
        aside: fileURLToPath(new URL("./src/aside.html", import.meta.url)),
      },
    },
  },
});
