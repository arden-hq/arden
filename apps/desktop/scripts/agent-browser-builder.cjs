const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { assetFor } = require("../electron/agent-browser-manifest.cjs");

async function digest(filePath) {
  const body = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(body).digest("hex");
}

async function validCachedAsset(filePath, asset) {
  try {
    const stat = await fs.stat(filePath);
    return stat.size === asset.size && (await digest(filePath)) === asset.sha256;
  } catch {
    return false;
  }
}

async function downloadVerified(asset, cachePath) {
  if (await validCachedAsset(cachePath, asset)) return cachePath;
  const response = await fetch(asset.url, { redirect: "follow" });
  if (!response.ok) throw new Error(`failed to download ${asset.name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== asset.size) {
    throw new Error(`invalid ${asset.name} size: expected ${asset.size}, received ${bytes.length}`);
  }
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== asset.sha256) throw new Error(`invalid ${asset.name} SHA-256: ${actual}`);
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const temporary = `${cachePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, bytes, { mode: 0o755 });
  await fs.rename(temporary, cachePath);
  await fs.chmod(cachePath, 0o755);
  return cachePath;
}

async function installForTarget(projectDir, platform, arch, destination) {
  const asset = assetFor(platform, arch);
  const cachePath = path.join(projectDir, ".cache", "agent-browser", asset.name);
  await downloadVerified(asset, cachePath);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(cachePath, destination);
  await fs.chmod(destination, 0o755);
  return { asset, destination };
}

function resourcesDirForPack(context) {
  return context.electronPlatformName === "darwin"
    ? path.join(
        context.appOutDir,
        `${context.packager.appInfo.productFilename}.app`,
        "Contents",
        "Resources"
      )
    : path.join(context.appOutDir, "resources");
}

const ELECTRON_ARCH = Object.freeze({
  0: "ia32",
  1: "x64",
  2: "armv7l",
  3: "arm64",
  4: "universal"
});

async function verifyRipgrepTarget(context, resourcesDir) {
  const platform = context.electronPlatformName;
  const arch = ELECTRON_ARCH[context.arch];
  if (arch === undefined)
    throw new Error(`unsupported Electron target architecture: ${context.arch}`);
  if (platform !== process.platform || arch !== process.arch) {
    throw new Error(
      `cross-target package ${platform}-${arch} cannot reuse host ripgrep ${process.platform}-${process.arch}`
    );
  }
  const executable = platform === "win32" ? "rg.exe" : "rg";
  await fs.access(path.join(resourcesDir, "server", "bin", executable));
}

async function verifyLlamaTarget(context, resourcesDir, arch) {
  if (context.electronPlatformName !== "darwin") return;
  const binary = path.join(resourcesDir, "server", "llama", "llama-server");
  const archs = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim().split(/\s+/);
  const expected = arch === "x64" ? "x86_64" : arch;
  if (!archs.includes(expected)) {
    throw new Error(`llama-server is built for ${archs.join(", ")}, not ${expected}`);
  }
}

async function afterPack(context) {
  const platform = context.electronPlatformName;
  const arch = ELECTRON_ARCH[context.arch];
  if (arch === undefined || arch === "universal") {
    throw new Error(`unsupported Electron target architecture: ${context.arch}`);
  }
  const executable = platform === "win32" ? "agent-browser.exe" : "agent-browser";
  const resourcesDir = resourcesDirForPack(context);
  await verifyRipgrepTarget(context, resourcesDir);
  await verifyTerminalNative(context, resourcesDir, arch);
  await verifyLlamaTarget(context, resourcesDir, arch);
  if (platform === "darwin") {
    const { buildNativeHelpers } = require("./build-native-helpers.cjs");
    buildNativeHelpers({ directory: path.join(resourcesDir, "native"), arch });
  }
  const destination = path.join(resourcesDir, "agent-browser", "bin", executable);
  const installed = await installForTarget(
    context.packager.projectDir,
    platform,
    arch,
    destination
  );
  for (const name of ["LICENSE", "NOTICE"]) {
    await fs.copyFile(
      path.join(context.packager.projectDir, "third_party", "agent-browser", name),
      path.join(resourcesDir, "agent-browser", name)
    );
  }
  console.log(
    `[agent-browser] bundled ${installed.asset.name} (${installed.asset.sha256.slice(0, 12)}...)`
  );
}

async function verifyTerminalNative(context, resourcesDir, arch) {
  const moduleDir = path.join(resourcesDir, "app.asar.unpacked", "node_modules", "node-pty");
  const candidates = [
    path.join(moduleDir, "build", "Release"),
    path.join(moduleDir, "prebuilds", `${context.electronPlatformName}-${arch}`)
  ];
  for (const directory of candidates) {
    try {
      await fs.access(path.join(directory, "pty.node"));
      if (context.electronPlatformName !== "win32") {
        const helper = path.join(directory, "spawn-helper");
        await fs.access(helper);
        await fs.chmod(helper, (await fs.stat(helper)).mode | 0o111);
      }
      return;
    } catch {}
  }
  throw new Error(`node-pty native files missing for ${context.electronPlatformName}-${arch}`);
}

async function installDev() {
  const projectDir = path.resolve(__dirname, "..");
  const asset = assetFor();
  const destination = path.join(projectDir, ".cache", "agent-browser", asset.name);
  await downloadVerified(asset, destination);
  console.log(`[agent-browser] ready ${asset.name}`);
}

if (require.main === module) {
  if (process.argv.includes("--install-dev")) {
    installDev().catch((error) => {
      console.error(`[agent-browser] ${error.message}`);
      process.exitCode = 1;
    });
  }
}

module.exports = afterPack;
module.exports.installForTarget = installForTarget;
module.exports.downloadVerified = downloadVerified;
module.exports.resourcesDirForPack = resourcesDirForPack;
module.exports.verifyRipgrepTarget = verifyRipgrepTarget;
