const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { ARCH } = require("../../../tooling/node-values.mjs");

function resourcesDirForPack(context) {
  return path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents",
    "Resources"
  );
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
  await fs.access(path.join(resourcesDir, "server", "bin", "rg"));
}

async function verifyLlamaTarget(resourcesDir, arch) {
  const binary = path.join(resourcesDir, "server", "llama", "llama-server");
  const archs = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim().split(/\s+/);
  const expected = arch === ARCH.x64 ? "x86_64" : arch;
  if (!archs.includes(expected)) {
    throw new Error(`llama-server is built for ${archs.join(", ")}, not ${expected}`);
  }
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
      const helper = path.join(directory, "spawn-helper");
      await fs.access(helper);
      await fs.chmod(helper, (await fs.stat(helper)).mode | 0o111);
      return;
    } catch {}
  }
  throw new Error(`node-pty native files missing for ${context.electronPlatformName}-${arch}`);
}

async function afterPack(context) {
  const arch = ELECTRON_ARCH[context.arch];
  if (arch === undefined || arch === ARCH.universal) {
    throw new Error(`unsupported Electron target architecture: ${context.arch}`);
  }
  const resourcesDir = resourcesDirForPack(context);
  await verifyRipgrepTarget(context, resourcesDir);
  await verifyTerminalNative(context, resourcesDir, arch);
  await verifyLlamaTarget(resourcesDir, arch);
  const { buildNativeHelpers } = require("./build-native-helpers.cjs");
  buildNativeHelpers({ directory: path.join(resourcesDir, "native"), arch });
}

module.exports = afterPack;
module.exports.resourcesDirForPack = resourcesDirForPack;
module.exports.verifyRipgrepTarget = verifyRipgrepTarget;
