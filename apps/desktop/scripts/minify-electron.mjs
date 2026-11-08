// esbuild, not `bun build --no-bundle`: Bun inlines __dirname as the build
// machine's absolute path.
import { cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDirectory = path.join(desktopRoot, "electron");
const outputDirectory = path.join(desktopRoot, "dist", "electron");

await rm(outputDirectory, { recursive: true, force: true });
await cp(sourceDirectory, outputDirectory, {
  recursive: true,
  filter: (source) => !/\.cjs$|\.d\.cts$|tsconfig\.json$|\.DS_Store$/.test(source)
});
const modules = (await readdir(sourceDirectory, { recursive: true })).filter(
  (name) => name.endsWith(".cjs") && !name.endsWith(".d.cts")
);
if (!modules.includes("main.cjs")) throw new Error("electron/main.cjs is missing");
await Promise.all(
  modules.map(async (name) => {
    const { code } = await transform(await readFile(path.join(sourceDirectory, name), "utf8"), {
      loader: "js",
      format: "cjs",
      platform: "node",
      target: "node24",
      minify: true,
      keepNames: true,
      legalComments: "none",
      sourcefile: name
    });
    if (/__dirname\s*=\s*["']/.test(code)) throw new Error(`${name} inlined __dirname`);
    await writeFile(path.join(outputDirectory, name), code);
  })
);
