import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { readJsonFile } from "../../../../tooling/json-edge.mjs";
import { ARCH, RELEASE_CHANNEL } from "../../../../tooling/node-values.mjs";
import { bucket, releaseChannel, team } from "./release-context.mjs";
import { NOTARIZATION } from "./release-context.mjs";

export function releaseVersion(value) {
  const channel = typeof value === "string" ? releaseChannel(value) : undefined;
  if (channel === undefined) {
    throw new Error(
      `Release version must be X.Y.Z or X.Y.Z-beta.N (got ${JSON.stringify(value)}); see docs/releasing.md`
    );
  }
  return { version: value, prerelease: channel === RELEASE_CHANNEL.beta, channel };
}

export function assertNoBundledGoogleClient(document) {
  if (document?.version !== 1 || document.client !== null) {
    throw new Error(
      "Release must contain an explicit null Google client; never bundle the developer's client"
    );
  }
}

export function expectedAssets(version) {
  const { channel } = releaseVersion(version);
  return [
    `Arden-${version}-arm64.dmg`,
    `Arden-${version}-arm64.zip`,
    `Arden-${version}-arm64.dmg.blockmap`,
    `Arden-${version}-arm64.zip.blockmap`,
    `${channel}-mac.yml`,
    ...(channel === RELEASE_CHANNEL.latest ? ["beta-mac.yml"] : [])
  ];
}

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

export async function verifyManifest(directory) {
  const manifest = await readJsonFile(path.join(directory, "release-manifest.json"));
  const expected = expectedAssets(manifest.version);
  if (
    manifest.schema !== 2 ||
    manifest.arch !== ARCH.arm64 ||
    manifest.bucket !== bucket ||
    !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.length !== expected.length ||
    manifest.signingTeam !== team ||
    manifest.notarization !== NOTARIZATION.stapledAndAssessed ||
    manifest.prerelease !== releaseVersion(manifest.version).prerelease
  )
    throw new Error("Invalid release manifest");
  for (const name of expected) {
    const entry = manifest.assets.find((item) => item.name === name);
    if (
      !entry ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      (await sha256(path.join(directory, name))) !== entry.sha256
    ) {
      throw new Error(`Missing or modified release asset: ${name}`);
    }
  }
  return manifest;
}

export function assertReleaseTag({ tag, version }) {
  if (tag !== undefined && tag !== `v${version}`)
    throw new Error(
      `Tag ${tag} does not match the package version ${version} (expected v${version})`
    );
}
