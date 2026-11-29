import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { engineRoot } from "./engine.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const STD_ENTRIES = [
  "atomic-file",
  "count",
  "paths",
  "retry",
  "sleep",
  "text",
  "url",
  "vault-card",
  "vault-contact",
  "vault-key"
];

await mkdir(path.join(desktopRoot, "electron", "vendor"), { recursive: true });
await build({
  stdin: {
    contents: STD_ENTRIES.map((entry) => `export * from "@arden-hq/std/${entry}";`).join("\n"),
    resolveDir: desktopRoot,
    sourcefile: "std-entries.js"
  },
  outfile: path.join(desktopRoot, "electron", "vendor", "std.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  legalComments: "none",
  logLevel: "warning"
});

const cursorMotion = await build({
  stdin: {
    contents: 'export { createCursorMotion, cursorTransforms } from "@/lib/motion/cursorMotion";',
    resolveDir: desktopRoot,
    sourcefile: "cursor-motion-entry.js"
  },
  write: false,
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "ArdenCursorMotion",
  target: "es2022",
  minify: true,
  legalComments: "none",
  logLevel: "warning"
});
const cursorMotionSource = cursorMotion.outputFiles[0].text.replaceAll("</script", "<\\/script");

await build({
  stdin: {
    contents: [
      'export { appChord } from "@/lib/shell/browserChords";',
      `export const CURSOR_MOTION_SOURCE = ${JSON.stringify(cursorMotionSource)};`
    ].join("\n"),
    resolveDir: desktopRoot,
    sourcefile: "shared-entries.js"
  },
  outfile: path.join(desktopRoot, "electron", "vendor", "shared.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  legalComments: "none",
  logLevel: "warning"
});

await build({
  entryPoints: [path.join(engineRoot(desktopRoot), "libs", "headless", "src", "chatgpt-login.ts")],
  outfile: path.join(desktopRoot, "electron", "vendor", "chatgpt-login.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  conditions: ["arden-source"],
  nodePaths: [
    path.join(desktopRoot, "node_modules"),
    path.join(engineRoot(desktopRoot), "node_modules")
  ],
  legalComments: "none",
  logLevel: "warning"
});
