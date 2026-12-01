import { existsSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { desktopRoot, enginePackage } from "./engine.mjs";

const repositoryRoot = path.resolve(desktopRoot, "../..");
const serverRoot = enginePackage("server");
const sqliteThreadRoot = enginePackage("sqlite-thread");
const outputDirectory = path.join(desktopRoot, "dist", "server");
const outputFile = path.join(outputDirectory, "daemon.mjs");
const entryFile = path.join(serverRoot, "dist", "daemon.js");
const serverRequire = createRequire(path.join(serverRoot, "package.json"));
const quickJsRequire = createRequire(serverRequire.resolve("quickjs-emscripten"));
const quickJsWasmSource = quickJsRequire.resolve("@jitl/quickjs-wasmfile-release-sync/wasm");
const quickJsWasmOutput = path.join(outputDirectory, "emscripten-module.wasm");
const authoredPromptsSource = path.join(serverRoot, "dist", "prompts", "authored");
const authoredPromptsOutput = path.join(outputDirectory, "authored");
const release = process.argv.includes("--release");
const sourceMapDirectory = path.join(desktopRoot, "dist", "sourcemaps", "server");
const releaseFlags = release ? ["--minify", "--keep-names", "--sourcemap=external"] : [];

function run(command, args, cwd = repositoryRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "inherit"
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code ?? "unknown"}`));
    });
  });
}

await run("bun", ["run", "build:libs"], repositoryRoot);
await run("bun", ["run", "build"], serverRoot);
await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await run("bun", [
  "build",
  entryFile,
  "--target=node",
  "--format=esm",
  ...releaseFlags,
  `--outdir=${outputDirectory}`,
  `--entry-naming=${path.basename(outputFile)}`
]);
await run("bun", [
  "build",
  path.join(sqliteThreadRoot, "dist/thread.js"),
  "--target=node",
  "--format=esm",
  ...releaseFlags,
  `--outdir=${outputDirectory}`,
  "--entry-naming=thread.js"
]);
await run("bun", [
  "build",
  path.join(serverRoot, "dist/providers/prompt-image-worker.js"),
  "--target=node",
  "--format=esm",
  ...releaseFlags,
  `--outdir=${outputDirectory}`,
  "--entry-naming=prompt-image-worker.js"
]);
await run("node", [path.join(desktopRoot, "scripts", "check-image-worker.mjs")]);
await rm(sourceMapDirectory, { recursive: true, force: true });
if (release) {
  await mkdir(sourceMapDirectory, { recursive: true });
  for (const name of ["daemon.mjs.map", "thread.js.map", "prompt-image-worker.js.map"]) {
    await rename(path.join(outputDirectory, name), path.join(sourceMapDirectory, name));
  }
}
await copyFile(quickJsWasmSource, quickJsWasmOutput);
await cp(authoredPromptsSource, authoredPromptsOutput, { recursive: true });
await copyFile(
  path.join(serverRoot, "dist", "browser", "procedures", "POMERADO-LICENSE.md"),
  path.join(outputDirectory, "POMERADO-LICENSE.md")
);
const vadWeightsOutput = path.join(outputDirectory, "firered-stream-vad.bin");
await copyFile(path.join(serverRoot, "dist", "aside", "firered-stream-vad.bin"), vadWeightsOutput);
await copyFile(
  path.join(serverRoot, "dist", "aside", "FIREREDVAD-LICENSE.md"),
  path.join(outputDirectory, "FIREREDVAD-LICENSE.md")
);
const { rgPath } = serverRequire("@vscode/ripgrep");
const ripgrepOutput = path.join(outputDirectory, "bin", "rg");
await mkdir(path.dirname(ripgrepOutput), { recursive: true });
await copyFile(rgPath, ripgrepOutput);
await chmod(ripgrepOutput, 0o755);
await run("node", [path.join(desktopRoot, "scripts", "stage-llama.mjs")]);
await run("node", [path.join(desktopRoot, "scripts", "stage-google-oauth.mjs")]);
await run("node", [path.join(desktopRoot, "scripts", "stage-slack-oauth.mjs")]);
await run("node", [path.join(desktopRoot, "scripts", "stage-github-oauth.mjs")]);

if ((await stat(outputFile)).size === 0) throw new Error("The Arden server bundle is empty");
if ((await stat(quickJsWasmOutput)).size === 0) throw new Error("The QuickJS runtime is empty");
if ((await stat(vadWeightsOutput)).size === 0)
  throw new Error("The FireRedVAD weights asset is empty");
if ((await stat(path.join(authoredPromptsOutput, "chat", "base.md"))).size === 0) {
  throw new Error("The authored prompt assets are empty");
}
