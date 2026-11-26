import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { compareVersions } from "./update-smoke-plan.mjs";
import { parseJson } from "../../../../tooling/json-edge.mjs";
import { RELEASE_CHANNEL } from "../../../../tooling/node-values.mjs";
import {
  bucket,
  r2Endpoint,
  releaseChannel,
  releaseFeedUrl,
  repository
} from "./release-context.mjs";
import { expectedAssets, releaseVersion, sha256, verifyManifest } from "./release-manifest.mjs";
import {
  PUBLISH_STEP_KIND,
  RELEASE_FILE_NAME,
  builderYaml,
  cacheControl,
  stableDmg
} from "./release-context.mjs";

const IMMUTABLE_CACHE = "immutable";

const stagingPrefix = (version) => `staging/${releaseVersion(version).version}/`;

const feedPrefix = (channel) => `mac/${channel}/`;

export function stagePlan(version) {
  return [...expectedAssets(version), "SHA256SUMS", "release-manifest.json"].map((name) => ({
    name,
    key: `${stagingPrefix(version)}${name}`
  }));
}

/**
 * @param {{ version: string, liveBeta: string | undefined }} input
 * @returns {ReadonlyArray<"latest" | "beta">}
 */

export function publishChannels({ version, liveBeta }) {
  const { channel } = releaseVersion(version);
  if (channel === RELEASE_CHANNEL.beta) return ["beta"];
  const betaAhead =
    liveBeta !== undefined &&
    releaseChannel(liveBeta) === RELEASE_CHANNEL.beta &&
    compareVersions(liveBeta, version) > 0;
  return betaAhead ? ["latest"] : ["latest", "beta"];
}

/**
 * @param {string} version
 * @param {ReadonlyArray<"latest" | "beta">} [channels] publishChannels; the version's own by default
 */

export function publishPlan(version, channels = [releaseVersion(version).channel]) {
  const from = (name) => `${stagingPrefix(version)}${name}`;
  const zip = `Arden-${version}-arm64.zip`;
  const dmg = `Arden-${version}-arm64.dmg`;
  return channels.flatMap((channel) => {
    const to = (name) => `${feedPrefix(channel)}${name}`;
    const metadata = `${channel}-mac.yml`;
    return [
      ...[zip, `${zip}.blockmap`, dmg, `${dmg}.blockmap`].map((name) => ({
        kind: "copy",
        from: from(name),
        to: to(name),
        cache: "immutable"
      })),
      { kind: "verify", zip: to(zip), metadata: from(metadata) },
      { kind: "copy", from: from(dmg), to: to(stableDmg), cache: "revalidate" },
      { kind: "copy", from: from(metadata), to: to(metadata), cache: "revalidate" }
    ];
  });
}

function contentType(name) {
  if (name.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (name.endsWith(".zip")) return "application/zip";
  if (name.endsWith(".yml")) return "text/yaml; charset=utf-8";
  if (name.endsWith(".json")) return "application/json";
  if (name === RELEASE_FILE_NAME.checksums) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export function releaseBucket(env) {
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY)
    throw new Error(
      "Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (the arden-releases upload key)"
    );
  const client = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto"
  });
  const url = (key) => `${r2Endpoint}/${bucket}/${key}`;
  const send = async (key, init, allowed = []) => {
    const response = await client.fetch(url(key), init);
    if (!response.ok && !allowed.includes(response.status))
      throw new Error(`${init.method ?? "GET"} ${key} failed: HTTP ${response.status}`);
    return response;
  };
  return {
    async head(key) {
      const response = await send(key, { method: "HEAD" }, [404]);
      if (response.status === 404) return undefined;
      return { sha256: response.headers.get("x-amz-meta-sha256") ?? undefined };
    },
    async put(key, body, { sha256: digest, cache }) {
      await send(key, {
        method: "PUT",
        body,
        headers: {
          "content-type": contentType(key),
          "cache-control": cacheControl[cache],
          "x-amz-meta-sha256": digest
        }
      });
    },
    async copy(from, to, { sha256: digest, cache }) {
      await send(to, {
        method: "PUT",
        headers: {
          "x-amz-copy-source": `/${bucket}/${from}`,
          "x-amz-metadata-directive": "REPLACE",
          "content-type": contentType(to),
          "cache-control": cacheControl[cache],
          "x-amz-meta-sha256": digest
        }
      });
    },
    async text(key) {
      return (await send(key, { method: "GET" })).text();
    },
    async textIfAny(key) {
      const response = await send(key, { method: "GET" }, [404]);
      return response.status === 404 ? undefined : response.text();
    },
    async sha512(key) {
      const response = await send(key, { method: "GET" });
      if (!response.body) throw new Error(`${key} has no body`);
      const digest = createHash("sha512");
      for await (const bytes of response.body) digest.update(bytes);
      return digest.digest("base64");
    }
  };
}

export async function stage({ version, directory }) {
  if (!directory) throw new Error("stage requires --directory (the verified build output)");
  const manifest = await verifyManifest(path.resolve(directory));
  if (manifest.version !== version)
    throw new Error(`${directory} holds ${manifest.version}, not ${version}`);
  const sums = manifest.assets.map((item) => `${item.sha256}  ${item.name}\n`).join("");
  if ((await readFile(path.join(directory, "SHA256SUMS"), "utf8")) !== sums)
    throw new Error("SHA256SUMS changed");
  const releases = releaseBucket(process.env);
  const { channel } = releaseVersion(version);
  if (await releases.head(`${feedPrefix(channel)}Arden-${version}-arm64.zip`))
    throw new Error(`${version} is already published; stage a new version instead`);
  for (const { name, key } of stagePlan(version)) {
    const file = path.join(directory, name);
    await releases.put(key, await readFile(file), {
      sha256: await sha256(file),
      cache: "revalidate"
    });
    console.log(`Uploaded ${key}`);
  }
  console.log(
    `Staged ${version} at ${stagingPrefix(version)}. Nothing is published yet: the Release workflow smoke-tests it, then publishes.`
  );
}

export async function publish({ version }) {
  const releases = releaseBucket(process.env);
  const manifest = parseJson(await releases.text(`${stagingPrefix(version)}release-manifest.json`));
  if (manifest.version !== version) throw new Error(`Staged manifest is for ${manifest.version}`);
  const digests = new Map(manifest.assets.map((item) => [item.name, item.sha256]));
  const yaml = builderYaml(path.join(repository, "apps/desktop"));
  const betaFile = await releases.textIfAny(`${feedPrefix("beta")}beta-mac.yml`);
  const offered = betaFile === undefined ? undefined : yaml.load(betaFile)?.version;
  const liveBeta = typeof offered === "string" ? offered : undefined;
  const channels = publishChannels({ version, liveBeta });
  const plan = publishPlan(version, channels);
  for (const step of plan) {
    if (step.kind !== PUBLISH_STEP_KIND.copy) continue;
    const source = await releases.head(step.from);
    if (!source || source.sha256 !== digests.get(path.posix.basename(step.from)))
      throw new Error(`Staged file missing or changed: ${step.from}`);
  }
  for (const step of plan) {
    if (step.kind === PUBLISH_STEP_KIND.verify) {
      const metadata = yaml.load(await releases.text(step.metadata));
      if (metadata?.version !== version)
        throw new Error(`Staged ${step.metadata} names another version`);
      const name = path.posix.basename(step.zip);
      const entry = metadata.files?.find((item) => item.url === name);
      if (!entry || entry.sha512 !== (await releases.sha512(step.zip)))
        throw new Error(`${step.zip} does not match ${step.metadata}; the feed was not switched`);
      console.log(`Verified ${step.zip} against ${step.metadata}`);
      continue;
    }
    const digest = digests.get(path.posix.basename(step.from));
    if (step.cache === IMMUTABLE_CACHE) {
      const existing = await releases.head(step.to);
      if (existing?.sha256 === digest) continue;
      if (existing)
        throw new Error(`${step.to} exists with other contents; refusing to replace it`);
    }
    await releases.copy(step.from, step.to, { sha256: digest, cache: step.cache });
    console.log(`Published ${step.to}`);
  }
  for (const live of channels)
    console.log(`Arden ${version} is live on the ${live} channel (${releaseFeedUrl(live)}).`);
}
