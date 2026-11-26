import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseBucket } from "./release-publish.mjs";
import { readJsonFile } from "../../../../tooling/json-edge.mjs";
import { PLATFORM, ARCH, CLI_FLAG } from "../../../../tooling/node-values.mjs";

const vendor = fileURLToPath(new URL("../../third_party/agent-browser/", import.meta.url));
const source = await readJsonFile(path.join(vendor, "source.json"));
const output = process.argv[2];
const publish = process.argv[3] === CLI_FLAG.publish;
if (!output || process.argv.length > 4 || (process.argv[3] && !publish))
  throw new Error("Usage: node browser-engine.mjs OUTPUT_DIRECTORY [--publish]");
if (process.platform !== PLATFORM.darwin || process.arch !== ARCH.arm64)
  throw new Error("This reviewed engine build targets macOS ARM64 only");
if (publish && process.env.GITHUB_REF_NAME !== `agent-browser-${source.version}`)
  throw new Error("Publishing requires the matching agent-browser release tag");

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const SOCKET_SAFE_TEMP_PREFIX = "/tmp/arden-browser-engine-";
const temporary = await mkdtemp(SOCKET_SAFE_TEMP_PREFIX);
const run = (command, args) => execFileSync(command, args, { cwd: temporary, stdio: "inherit" });
try {
  run("git", ["init", "--quiet"]);
  run("git", ["fetch", "--depth=1", source.repository, source.commit]);
  run("git", ["checkout", "--detach", "FETCH_HEAD"]);
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: temporary,
    encoding: "utf8"
  }).trim();
  if (commit !== source.commit) throw new Error("Engine source revision mismatch");
  const patch = path.join(vendor, "nested-frames.patch");
  run("git", ["apply", "--check", patch]);
  run("git", ["apply", patch]);
  const cargo = [`+${source.rust}`];
  run("cargo", [...cargo, "test", "--locked", "--manifest-path", "cli/Cargo.toml"]);
  run("cargo", [...cargo, "build", "--release", "--locked", "--manifest-path", "cli/Cargo.toml"]);
  const binary = path.join(temporary, "cli/target/release/agent-browser");
  const bytes = await readFile(binary);
  const name = "agent-browser-darwin-arm64";
  const key = `dependencies/agent-browser/${source.version}/${name}`;
  const manifest = {
    ...source,
    platform: "darwin-arm64",
    name,
    size: bytes.length,
    sha256: digest(bytes),
    url: `https://downloads.fromarden.com/${key}`,
    patchSha256: digest(await readFile(patch)),
    cargoLockSha256: digest(await readFile(path.join(temporary, "cli/Cargo.lock"))),
    dashboard: "not bundled; Arden does not expose dashboard commands"
  };
  await mkdir(output, { recursive: true });
  await copyFile(binary, path.join(output, name));
  await writeFile(path.join(output, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (publish) {
    const bucket = releaseBucket(process.env);
    const existing = await bucket.head(key);
    if (existing && existing.sha256 !== manifest.sha256)
      throw new Error("Engine revision already exists with different bytes; use a new revision");
    if (!existing) await bucket.put(key, bytes, { sha256: manifest.sha256, cache: "immutable" });
    const published = await fetch(manifest.url);
    if (!published.ok || digest(Buffer.from(await published.arrayBuffer())) !== manifest.sha256)
      throw new Error("Published engine failed download verification");
  }
  console.log(JSON.stringify(manifest, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
