import { cp, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDirectory = path.join(desktopRoot, "electron");
const outputDirectory = path.join(desktopRoot, "dist", "electron");
const release = process.argv.includes("--release");

const resolveEntry = (stem) => {
  const tsPath = path.join(sourceDirectory, `${stem}.ts`);
  if (existsSync(tsPath)) return tsPath;
  const cjsPath = path.join(sourceDirectory, `${stem}.cjs`);
  if (existsSync(cjsPath)) return cjsPath;
  throw new Error(`electron/${stem}.{ts,cjs} is missing`);
};

const EXTERNAL_PACKAGES = [
  "electron",
  "electron-updater",
  "node-pty",
  "@arden-hq/protocol",
  "@arden-hq/protocol/*",
  "effect",
  "effect/*"
];

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

await cp(sourceDirectory, outputDirectory, {
  recursive: true,
  filter: (source) =>
    !/\.(?:ts|cjs|d\.cts|d\.ts)$|tsconfig\.json$|\.DS_Store$|(?:^|\/)vendor(?:\/|$)/.test(source)
});

const common = {
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node24",
  minify: release,
  keepNames: true,
  legalComments: "none",
  logLevel: "warning"
};

await Promise.all([
  build({
    ...common,
    entryPoints: [resolveEntry("main")],
    outfile: path.join(outputDirectory, "main.cjs"),
    external: EXTERNAL_PACKAGES
  }),
  build({
    ...common,
    entryPoints: [resolveEntry("preload")],
    outfile: path.join(outputDirectory, "preload.cjs"),
    external: ["electron"]
  })
]);
