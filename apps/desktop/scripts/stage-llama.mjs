import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

/**
 * Stage the pinned llama.cpp `llama-server` (local models: Wiki search
 * embeddings and the decision model) into dist/server/llama for this Mac's
 * architecture. The release archive is checked against the size and SHA-256 in
 * resources/llama/manifest.json (the GitHub release API publishes the digest).
 *
 * Only `llama-server`, the dylibs it loads through `@rpath` (read with otool,
 * transitively) and the licence are copied, as plain files under the install
 * names the binaries ask for, so the folder holds no symlinks. The binaries
 * find the dylibs with `@loader_path`, so they stay in one folder.
 *
 * Signing: the archive is ad-hoc linker-signed. dist/server ships as
 * extraResources, and electron-builder's signer (@electron/osx-sign walkAsync)
 * signs every Mach-O file under Contents with the Developer ID, hardened
 * runtime and a timestamp.
 */

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await readFile(path.join(desktopRoot, "resources", "llama", "manifest.json"), "utf8")
);
const outputRoot = path.join(desktopRoot, "dist", "server", "llama");
const cacheRoot = process.env.ARDEN_LLAMA_CACHE ?? path.join(homedir(), ".cache", "arden", "llama");

const hashFile = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

const verify = async (file, asset) => {
  const details = await stat(file).catch(() => null);
  if (details?.size !== asset.bytes) return false;
  return (await hashFile(file)) === asset.sha256;
};

const download = async (asset, destination) => {
  const temporary = `${destination}.partial-${process.pid}`;
  await mkdir(path.dirname(destination), { recursive: true });
  try {
    console.log(`[llama] downloading ${asset.name}`);
    const response = await fetch(asset.url, { redirect: "follow" });
    if (!response.ok || response.body === null) {
      throw new Error(`Could not download ${asset.name}: HTTP ${response.status}`);
    }
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { mode: 0o600 }));
    if (!(await verify(temporary, asset))) {
      throw new Error(`Downloaded llama.cpp archive failed verification: ${asset.name}`);
    }
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
};

const machOTool = "otool";

const rpathLibraries = (file) =>
  execFileSync(machOTool, ["-L", file], { encoding: "utf8" })
    .split("\n")
    .slice(1)
    .map((line) => /^\s*@rpath\/(\S+)/u.exec(line)?.[1])
    .filter((name) => name !== undefined && name !== path.basename(file));

const closure = (folder) => {
  const wanted = new Set(["llama-server"]);
  const queue = ["llama-server"];
  while (queue.length > 0) {
    const name = queue.shift();
    for (const library of rpathLibraries(path.join(folder, name))) {
      if (wanted.has(library)) continue;
      wanted.add(library);
      queue.push(library);
    }
  }
  return [...wanted].sort();
};

if (process.platform !== "darwin") {
  console.log("[llama] skipped: local models ship on macOS only");
  process.exit(0);
}
const asset = manifest.assets[process.arch];
if (asset === undefined) throw new Error(`No pinned llama.cpp build for ${process.arch}`);

const archive = path.join(cacheRoot, manifest.tag, asset.name);
if (!(await verify(archive, asset))) await download(asset, archive);

const unpacked = await mkdtemp(path.join(tmpdir(), "arden-llama-"));
try {
  execFileSync("tar", ["-xzf", archive, "-C", unpacked]);
  const folder = path.join(unpacked, `llama-${manifest.tag}`);
  const files = closure(folder);
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  for (const name of files) {
    await copyFile(path.join(folder, name), path.join(outputRoot, name));
    await chmod(path.join(outputRoot, name), 0o755);
  }
  await copyFile(path.join(folder, "LICENSE"), path.join(outputRoot, "LICENSE"));
  const probe = spawnSync(path.join(outputRoot, "llama-server"), ["--version"], {
    encoding: "utf8"
  });
  const version = /\(build (\d+),/u.exec(`${probe.stdout}${probe.stderr}`)?.[1];
  if (probe.status !== 0 || `b${version}` !== manifest.tag) {
    throw new Error(`The staged llama-server does not run as ${manifest.tag}: ${probe.stderr}`);
  }
  console.log(`[llama] staged llama.cpp ${manifest.tag} ${process.arch}: ${files.join(", ")}`);
} finally {
  await rm(unpacked, { recursive: true, force: true });
}
