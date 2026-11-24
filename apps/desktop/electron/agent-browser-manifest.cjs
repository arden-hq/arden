const VERSION = "0.38.1";
const RELEASE_BASE = `https://github.com/vercel-labs/agent-browser/releases/download/v${VERSION}`;

/** @typedef {{ name: string, sha256: string, size: number, version?: string, url?: string }} AgentBrowserAsset */

/** @type {Readonly<Record<string, AgentBrowserAsset | undefined>>} */
const ASSETS = Object.freeze({
  "darwin-arm64": {
    name: "agent-browser-darwin-arm64-0.38.1-arden.4",
    version: "0.38.1-arden.4",
    url: "https://downloads.fromarden.com/dependencies/agent-browser/0.38.1-arden.4/agent-browser-darwin-arm64",
    sha256: "6b5519fee030cf587bfcace7072f41974aa988f7e4c4cb4e86820a441531e680",
    size: 14072496
  },
  "darwin-x64": {
    name: "agent-browser-darwin-x64",
    sha256: "9187f885f7da0a6d880ff6d2e7dea58e17bea490a1fec85bbb6a36067272ea8e",
    size: 17_378_184
  }
});

function assetFor(arch = process.arch) {
  const key = `darwin-${arch}`;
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
