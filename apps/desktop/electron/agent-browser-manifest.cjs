const VERSION = "0.38.1";
const RELEASE_BASE = `https://github.com/vercel-labs/agent-browser/releases/download/v${VERSION}`;

/** @typedef {{ name: string, sha256: string, size: number, version?: string, url?: string }} AgentBrowserAsset */

/** @type {Readonly<Record<string, AgentBrowserAsset | undefined>>} */
const ASSETS = Object.freeze({
  "darwin-arm64": {
    name: "agent-browser-darwin-arm64-0.38.1-arden.3",
    version: "0.38.1-arden.3",
    url: "https://downloads.fromarden.com/dependencies/agent-browser/0.38.1-arden.3/agent-browser-darwin-arm64",
    sha256: "cdcebc9ba4d1512377249d53c8b2397b6d8a153e20f0a13d41fb9e855a1e8df1",
    size: 14072496
  },
  "darwin-x64": {
    name: "agent-browser-darwin-x64",
    sha256: "9187f885f7da0a6d880ff6d2e7dea58e17bea490a1fec85bbb6a36067272ea8e",
    size: 17_378_184
  },
  "linux-arm64": {
    name: "agent-browser-linux-arm64",
    sha256: "937b315ee0761e8a62f7950ddcfef9b3d3d8e8d5eb9c9d2bf9e23e5725664511",
    size: 15_832_320
  },
  "linux-x64": {
    name: "agent-browser-linux-x64",
    sha256: "5100149a1903211c889de4e545bf36d90803740cea4f99aa22651649f9205ea1",
    size: 18_247_376
  },
  "win32-x64": {
    name: "agent-browser-win32-x64.exe",
    sha256: "70bd758b2a5a72b18055f60ff877d2297d036c4104e3bc94af6f7c1ceb941408",
    size: 17_868_288
  }
});

function assetFor(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  const asset = ASSETS[key];
  if (!asset) {
    const supported = Object.keys(ASSETS).join(", ");
    throw new Error(
      `agent-browser ${VERSION} does not support ${key}; supported targets: ${supported}`
    );
  }
  return {
    ...asset,
    key,
    version: asset.version ?? VERSION,
    url: asset.url ?? `${RELEASE_BASE}/${asset.name}`
  };
}

module.exports = { assetFor };
