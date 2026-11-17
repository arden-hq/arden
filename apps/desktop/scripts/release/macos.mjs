#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AwsClient } from "aws4fetch";
import { compareVersions } from "./update-smoke.mjs";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const bucket = "arden-releases";
const r2Endpoint = "https://b146979a7460f9a43e40a3ef9e10faa5.r2.cloudflarestorage.com";
const team = "95656N7448";
const signingName = `Timur Ganiev (${team})`;
const identity = `Developer ID Application: ${signingName}`;

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: repository, stdio: "inherit", ...options });
}
function capture(command, args, options = {}) {
  return run(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options
  }).trim();
}

const require = createRequire(import.meta.url);
const { releaseChannel, releaseFeedUrl } = require("../../electron/release-channel.cjs");
const { KEYCHAIN_ACCESS_GROUP } = require("../../electron/browser-passkeys.cjs");
const {
  finishedReleaseNotes,
  parseReleaseNotes,
  releaseNotesBody,
  releaseNotesFile,
  releaseNotesProblem
} = require("../../electron/release-notes.cjs");

export function releaseVersion(value) {
  const channel = typeof value === "string" ? releaseChannel(value) : undefined;
  if (channel === undefined) {
    throw new Error(
      `Release version must be X.Y.Z or X.Y.Z-beta.N (got ${JSON.stringify(value)}); see docs/releasing.md`
    );
  }
  return { version: value, prerelease: channel === "beta", channel };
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
    ...(channel === "latest" ? ["beta-mac.yml"] : [])
  ];
}

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

export async function verifyManifest(directory) {
  const manifest = JSON.parse(
    await readFile(path.join(directory, "release-manifest.json"), "utf8")
  );
  const expected = expectedAssets(manifest.version);
  if (
    manifest.schema !== 2 ||
    manifest.arch !== "arm64" ||
    manifest.bucket !== bucket ||
    !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.length !== expected.length ||
    manifest.signingTeam !== team ||
    manifest.notarization !== "stapled-and-assessed" ||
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

export function notaryAuth({ profile, env }) {
  const key = {
    path: env.APPLE_API_KEY,
    id: env.APPLE_API_KEY_ID,
    issuer: env.APPLE_API_ISSUER
  };
  const keyParts = Object.values(key).filter(Boolean).length;
  if (profile && keyParts > 0)
    throw new Error("Use either --profile or the APPLE_API_KEY variables, not both");
  if (profile) return { kind: "profile", profile };
  if (keyParts === 3) return { kind: "api-key", ...key };
  if (keyParts > 0)
    throw new Error("APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER must all be set");
  return undefined;
}

const notaryArgs = (auth) =>
  auth.kind === "profile"
    ? ["--keychain-profile", auth.profile]
    : ["--key", auth.path, "--key-id", auth.id, "--issuer", auth.issuer];

/** The variables electron-builder's notarize step reads for each kind. */
const notaryEnv = (auth) =>
  auth.kind === "profile"
    ? { APPLE_KEYCHAIN_PROFILE: auth.profile }
    : { APPLE_API_KEY: auth.path, APPLE_API_KEY_ID: auth.id, APPLE_API_ISSUER: auth.issuer };

export function assertReleaseTag({ tag, version }) {
  if (tag !== undefined && tag !== `v${version}`)
    throw new Error(
      `Tag ${tag} does not match the package version ${version} (expected v${version})`
    );
}

/** electron-builder's own YAML reader. Bun's isolated install links only direct
 *  dependencies into apps/desktop/node_modules, so it is found through
 *  electron-builder → app-builder-lib, not beside them. */
function builderYaml(desktop) {
  const builder = realpathSync(path.join(desktop, "node_modules/electron-builder/package.json"));
  const library = createRequire(builder).resolve("app-builder-lib/package.json");
  return createRequire(library)("js-yaml");
}

function macCheck(auth) {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("The first release target is Apple Silicon; use a native arm64 Mac");
  }
  const identities = capture("security", ["find-identity", "-v", "-p", "codesigning"]);
  if (!identities.includes(identity))
    throw new Error(`Signing identity not available: ${identity}`);
  run("xcrun", ["--find", "notarytool"]);
  run("xcrun", ["--find", "swiftc"]);
  if (capture("bun", ["--version"]) !== "1.4.4") throw new Error("Install Bun 1.4.4");
  const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 16))
    throw new Error("Use Node 22.16+ or newer");
  if (auth) {
    capture("xcrun", ["notarytool", "history", ...notaryArgs(auth), "--output-format", "json"]);
  }
  console.log(
    `Signing identity available. Notarization credentials: ${auth ? `verified (${auth.kind})` : "not supplied"}.`
  );
}

export async function archiveSource({ ref, destination, sourceRepository = repository }) {
  const commit = capture("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
    cwd: sourceRepository
  });
  const archive = path.join(destination, "source.tar");
  const source = path.join(destination, "source");
  await mkdir(source);
  run("git", ["archive", "--format=tar", `--output=${archive}`, commit], { cwd: sourceRepository });
  run("tar", ["-xf", archive, "-C", source]);
  await rm(archive);
  return { source, commit };
}

/**
 * Programs that sit loose in Resources: the llama.cpp helper and its dylibs (they ship ad-hoc
 * signed) and the app's own compiled helpers. electron-builder re-signs them with the rest of
 * Contents, but `--deep` does not reach loose Mach-O files there, so each one is checked here:
 * our team and the hardened runtime.
 */
async function verifyLooseSignatures(app) {
  const resources = path.join(app, "Contents", "Resources");
  const llama = (await readdir(path.join(resources, "server", "llama"))).filter(
    (name) => name !== "LICENSE"
  );
  if (!llama.includes("llama-server")) throw new Error("Packaged app has no llama-server");
  const native = await readdir(path.join(resources, "native"));
  if (!native.includes("arden-apple")) throw new Error("Packaged app has no arden-apple");
  const files = [
    ...llama.map((name) => path.join(resources, "server", "llama", name)),
    ...native.map((name) => path.join(resources, "native", name))
  ];
  for (const file of files) {
    const signature = spawnSync("codesign", ["-dv", "--verbose=4", file], { encoding: "utf8" });
    const lines = signature.stderr.split("\n");
    const runtime = lines.some((line) =>
      /^CodeDirectory .*flags=0x[0-9a-f]+\(.*runtime/u.test(line)
    );
    if (signature.status !== 0 || !lines.includes(`TeamIdentifier=${team}`) || !runtime) {
      throw new Error(
        `${path.relative(resources, file)} is not signed by ${team} with the hardened runtime`
      );
    }
  }
  // arden-apple reads Calendar, Reminders and Contacts itself, so it carries those entitlements.
  const entitlements = spawnSync(
    "codesign",
    ["-d", "--entitlements", "-", "--xml", path.join(resources, "native", "arden-apple")],
    { encoding: "utf8" }
  ).stdout;
  for (const key of ["personal-information.calendars", "personal-information.addressbook"]) {
    if (!entitlements.includes(`com.apple.security.${key}`))
      throw new Error(`arden-apple is signed without the ${key} entitlement`);
  }
}

async function verifyApple(app) {
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  const signature = spawnSync("codesign", ["-dv", "--verbose=4", app], { encoding: "utf8" });
  if (signature.status !== 0 || !signature.stderr.split("\n").includes(`TeamIdentifier=${team}`)) {
    throw new Error("Packaged app has the wrong signing team");
  }
  await verifyLooseSignatures(app);
  run("xcrun", ["stapler", "validate", app]);
  run("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
}

/**
 * Touch ID passkeys in the browser (electron/browser-passkeys.cjs) need the
 * `keychain-access-groups` entitlement, which macOS accepts only with a
 * Developer ID provisioning profile for com.arden.desktop; an app signed with
 * it and no profile does not launch. The profile lives in the repository
 * (electron/signing/; it holds no private key, only the team, the App ID and
 * the certificate's public part). The entitlements are the app's own plus the
 * three the profile grants.
 */
async function passkeySigning({ desktop, temporary }) {
  const profile = path.join(desktop, "electron/signing/arden-developer-id.provisionprofile");
  if (!KEYCHAIN_ACCESS_GROUP.startsWith(`${team}.`))
    throw new Error("The passkey keychain group must belong to the signing team");
  // A profile that does not grant these, or has expired, signs an app macOS
  // refuses to launch: refuse it here, before anything is built or notarized.
  const granted = JSON.parse(
    capture("/bin/sh", [
      "-c",
      'security cms -D -i "$0" | plutil -extract Entitlements json -o - -',
      profile
    ])
  );
  const groups = granted["keychain-access-groups"] ?? [];
  const expires = capture("/bin/sh", [
    "-c",
    'security cms -D -i "$0" | plutil -extract ExpirationDate raw -o - -',
    profile
  ]);
  if (
    granted["com.apple.application-identifier"] !== `${team}.com.arden.desktop` ||
    !groups.some((group) => group === KEYCHAIN_ACCESS_GROUP || group === `${team}.*`) ||
    !(Date.parse(expires) > Date.now())
  )
    throw new Error(`${profile} does not grant Arden's passkey keychain group, or has expired`);
  const base = await readFile(path.join(desktop, "electron/entitlements.mac.plist"), "utf8");
  const added = [
    `    <key>com.apple.application-identifier</key>`,
    `    <string>${team}.com.arden.desktop</string>`,
    `    <key>com.apple.developer.team-identifier</key>`,
    `    <string>${team}</string>`,
    `    <key>keychain-access-groups</key>`,
    `    <array><string>${KEYCHAIN_ACCESS_GROUP}</string></array>`
  ].join("\n");
  const end = base.lastIndexOf("  </dict>");
  if (end < 0) throw new Error("electron/entitlements.mac.plist has no closing </dict>");
  const entitlements = path.join(temporary, "entitlements.passkeys.mac.plist");
  await writeFile(entitlements, `${base.slice(0, end)}${added}\n${base.slice(end)}`);
  return { profile: path.resolve(profile), entitlements };
}

const BUNDLED_NOTES = "dist/release-notes";

async function stageReleaseNotes({ folder, destination, version }) {
  const files = await Promise.all(
    (await readdir(folder))
      .filter((name) => name.endsWith(".md"))
      .map(async (name) => ({ name, text: await readFile(path.join(folder, name), "utf8") }))
  );
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  for (const { notes, text } of finishedReleaseNotes({ files, upTo: version }))
    await writeFile(path.join(destination, `${notes.version}.md`), text);
}

export function releaseConfig({ pkg, directory, commit, notes, passkeys }) {
  const { channel } = releaseVersion(pkg.version);
  return {
    ...pkg.build,
    extraResources: [
      ...(pkg.build.extraResources ?? []),
      { from: BUNDLED_NOTES, to: "release-notes" }
    ],
    releaseInfo: { releaseNotes: releaseNotesBody(notes) },
    extraMetadata: { ...pkg.build.extraMetadata, ardenCommit: commit },
    directories: { ...pkg.build.directories, output: directory },
    artifactName: "Arden-${version}-${arch}.${ext}",
    mac: {
      ...pkg.build.mac,
      identity: signingName,
      forceCodeSigning: true,
      hardenedRuntime: true,
      notarize: true,
      target: ["dmg", "zip"],
      ...(passkeys && {
        provisioningProfile: passkeys.profile,
        entitlements: passkeys.entitlements
      })
    },
    dmg: { ...pkg.build.dmg, writeUpdateInfo: true },
    detectUpdateChannel: false,
    generateUpdatesFilesForAllChannels: false,
    electronUpdaterCompatibility: ">=2.16",
    publish: [{ provider: "generic", url: releaseFeedUrl(channel), channel }]
  };
}

async function build({ ref, profile, output, tag }) {
  const auth = notaryAuth({ profile, env: process.env });
  if (!auth)
    throw new Error(
      "build requires --profile (a notarytool keychain profile) or the APPLE_API_KEY variables"
    );
  macCheck(auth);
  const temporary = await mkdtemp(path.join(tmpdir(), "arden-release-"));
  try {
    const { source, commit } = await archiveSource({ ref, destination: temporary });
    const desktop = path.join(source, "apps/desktop");
    const pkg = JSON.parse(await readFile(path.join(desktop, "package.json"), "utf8"));
    const { version, channel, prerelease } = releaseVersion(pkg.version);
    assertReleaseTag({ tag, version });
    const notesText = await readFile(path.join(source, releaseNotesFile(version)), "utf8").catch(
      () => undefined
    );
    const notesProblem = releaseNotesProblem({ version, text: notesText, tracked: true });
    if (notesText === undefined || notesProblem !== undefined) throw new Error(notesProblem);
    const notes = parseReleaseNotes(notesText);
    const directory = path.resolve(
      output ??
        path.join(repository, "apps/desktop/release", `${version}-arm64-${commit.slice(0, 12)}`)
    );
    await mkdir(directory, { recursive: true });
    if ((await readdir(directory)).length)
      throw new Error(`Output directory must be empty: ${directory}`);
    const env = {
      ...process.env,
      CSC_NAME: signingName,
      ARDEN_GOOGLE_OAUTH_CLIENT_FILE: path.join(temporary, "no-google-client.json")
    };
    for (const key of [
      "ARDEN_GOOGLE_OAUTH_CLIENT_SECRET",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "APPLE_ID",
      "APPLE_APP_SPECIFIC_PASSWORD",
      "APPLE_TEAM_ID",
      "APPLE_API_KEY",
      "APPLE_API_KEY_ID",
      "APPLE_API_ISSUER",
      "CSC_LINK",
      "CSC_KEY_PASSWORD",
      "CSC_IDENTITY_AUTO_DISCOVERY",
      "APPLE_KEYCHAIN_PROFILE"
    ])
      delete env[key];
    Object.assign(env, notaryEnv(auth));
    const passkeys = await passkeySigning({ desktop, temporary });
    const config = releaseConfig({ pkg, directory, commit, notes, passkeys });
    const configPath = path.join(desktop, "release-builder.json");
    await writeFile(configPath, JSON.stringify(config, null, 2));
    run("node", ["scripts/stage-google-oauth.mjs"], { cwd: desktop, env });
    assertNoBundledGoogleClient(
      JSON.parse(await readFile(path.join(desktop, "dist/google-oauth-client.json"), "utf8"))
    );
    for (const app of ["slack", "github"])
      run("node", [`scripts/stage-${app}-oauth.mjs`, "--required"], { cwd: desktop, env });
    // The archived source has no .engine. A release builds the pinned engine fresh from GitHub, in
    // its own folder: the machine's shared copy could have been edited. A tag from before
    // .engine-pin took the engine from npm and has nothing to sync.
    const pinned = existsSync(path.join(source, ".engine-pin"));
    const engineEnv = { ...env, ARDEN_ENGINE_CACHE: path.join(temporary, "engine") };
    if (pinned) run("node", ["tooling/engine-source.mjs", "sync"], { cwd: source, env: engineEnv });
    run("bun", ["install", "--frozen-lockfile"], { cwd: source, env });
    if (pinned)
      run("node", ["tooling/engine-source.mjs", "check"], { cwd: source, env: engineEnv });
    run("bun", ["run", "build"], { cwd: desktop, env });
    await stageReleaseNotes({
      folder: path.dirname(path.join(source, releaseNotesFile(version))),
      destination: path.join(desktop, BUNDLED_NOTES),
      version
    });
    assertNoBundledGoogleClient(
      JSON.parse(await readFile(path.join(desktop, "dist/google-oauth-client.json"), "utf8"))
    );
    run("bun", ["run", "typecheck"], { cwd: desktop, env });
    run(
      "node",
      [
        "node_modules/electron-builder/cli.js",
        "--config",
        configPath,
        "--mac",
        "--arm64",
        "--publish",
        "never"
      ],
      { cwd: desktop, env }
    );
    const app = path.join(directory, "mac-arm64/Arden.app");
    for (const provider of ["slack", "github"]) {
      const filename = `${provider}-oauth-client.json`;
      const staged = await readFile(path.join(desktop, "dist", filename), "utf8");
      const packaged = await readFile(path.join(app, "Contents/Resources", filename), "utf8");
      if (packaged !== staged || JSON.parse(packaged) === null)
        throw new Error(`Packaged ${provider} app credentials do not match the validated defaults`);
    }
    await verifyApple(app);
    if (
      passkeys &&
      !(await stat(path.join(app, "Contents/embedded.provisionprofile")).catch(() => null))
    )
      throw new Error("Packaged app is missing the provisioning profile its passkeys need");
    const plist = path.join(app, "Contents/Info.plist");
    if (
      capture("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", plist]) !==
        version ||
      capture("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", plist]) !==
        "com.arden.desktop"
    ) {
      throw new Error("Packaged application identity/version does not match release");
    }
    const metadata = builderYaml(desktop).load(
      await readFile(path.join(directory, `${channel}-mac.yml`), "utf8")
    );
    if (
      metadata.version !== version ||
      !Array.isArray(metadata.files) ||
      metadata.files.length !== 2 ||
      metadata.releaseNotes !== releaseNotesBody(notes)
    ) {
      throw new Error("Invalid updater metadata");
    }
    for (const extension of ["zip", "dmg"]) {
      const name = `Arden-${version}-arm64.${extension}`;
      const entry = metadata.files.find((item) => item.url === name);
      const artifact = path.join(directory, name);
      const digest = createHash("sha512");
      for await (const bytes of createReadStream(artifact)) digest.update(bytes);
      if (
        !entry ||
        entry.sha512 !== digest.digest("base64") ||
        entry.size !== (await stat(artifact)).size
      ) {
        throw new Error(`Updater metadata does not match ${name}`);
      }
    }
    if (channel === "latest")
      await writeFile(
        path.join(directory, "beta-mac.yml"),
        await readFile(path.join(directory, "latest-mac.yml"))
      );
    const dmg = path.join(directory, `Arden-${version}-arm64.dmg`);
    run("hdiutil", ["verify", dmg]);
    const assets = [];
    for (const name of expectedAssets(version))
      assets.push({ name, sha256: await sha256(path.join(directory, name)) });
    const manifest = {
      schema: 2,
      bucket,
      version,
      prerelease,
      arch: "arm64",
      sourceCommit: commit,
      builtAt: new Date().toISOString(),
      signingTeam: team,
      notarization: "stapled-and-assessed",
      assets
    };
    await writeFile(
      path.join(directory, "release-manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
    await writeFile(
      path.join(directory, "SHA256SUMS"),
      assets.map((item) => `${item.sha256}  ${item.name}\n`).join("")
    );
    console.log(
      `Verified artifacts: ${directory}\nNothing was uploaded. Run stage ${version} --directory <this directory> next.`
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const stagingPrefix = (version) => `staging/${releaseVersion(version).version}/`;
const feedPrefix = (channel) => `mac/${channel}/`;
const stableDmg = "Arden-latest-arm64.dmg";

export function stagePlan(version) {
  return [...expectedAssets(version), "SHA256SUMS", "release-manifest.json"].map((name) => ({
    name,
    key: `${stagingPrefix(version)}${name}`
  }));
}

/**
 * @param {{ version: string, liveBeta: string | undefined }} input
 *   liveBeta: what `mac/beta/beta-mac.yml` offers now, undefined when there is none
 * @returns {ReadonlyArray<"latest" | "beta">}
 */
export function publishChannels({ version, liveBeta }) {
  const { channel } = releaseVersion(version);
  if (channel === "beta") return ["beta"];
  const betaAhead =
    liveBeta !== undefined &&
    releaseChannel(liveBeta) === "beta" &&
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

const cacheControl = {
  immutable: "public, max-age=31536000, immutable",
  revalidate: "no-cache"
};

function contentType(name) {
  if (name.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (name.endsWith(".zip")) return "application/zip";
  if (name.endsWith(".yml")) return "text/yaml; charset=utf-8";
  if (name.endsWith(".json")) return "application/json";
  if (name === "SHA256SUMS") return "text/plain; charset=utf-8";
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

async function stage({ version, directory }) {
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

async function publish({ version }) {
  const releases = releaseBucket(process.env);
  const manifest = JSON.parse(
    await releases.text(`${stagingPrefix(version)}release-manifest.json`)
  );
  if (manifest.version !== version) throw new Error(`Staged manifest is for ${manifest.version}`);
  const digests = new Map(manifest.assets.map((item) => [item.name, item.sha256]));
  const yaml = builderYaml(path.join(repository, "apps/desktop"));
  const betaFile = await releases.textIfAny(`${feedPrefix("beta")}beta-mac.yml`);
  const offered = betaFile === undefined ? undefined : yaml.load(betaFile)?.version;
  const liveBeta = typeof offered === "string" ? offered : undefined;
  const channels = publishChannels({ version, liveBeta });
  const plan = publishPlan(version, channels);
  for (const step of plan) {
    if (step.kind !== "copy") continue;
    const source = await releases.head(step.from);
    if (!source || source.sha256 !== digests.get(path.posix.basename(step.from)))
      throw new Error(`Staged file missing or changed: ${step.from}`);
  }
  for (const step of plan) {
    if (step.kind === "verify") {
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
    if (step.cache === "immutable") {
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

export function parseArgs(args) {
  const [command = "help", ...rest] = args;
  const options = {};
  const allowed = {
    check: ["profile"],
    build: ["ref", "profile", "output", "tag"],
    stage: ["directory"],
    publish: [],
    help: []
  };
  if (!allowed[command]) throw new Error(`Unknown command: ${command}`);
  if (command === "stage" || command === "publish") {
    const [version] = rest.splice(0, 1);
    if (version === undefined || version.startsWith("--"))
      throw new Error(`${command} requires a version`);
    options.version = releaseVersion(version).version;
  }
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index].replace(/^--/, "");
    const value = rest[index + 1];
    if (
      !rest[index].startsWith("--") ||
      !allowed[command].includes(key) ||
      !value ||
      value.startsWith("--") ||
      key in options
    ) {
      throw new Error(`Invalid option: ${rest[index]}`);
    }
    options[key] = value;
  }
  return { command, options };
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command === "check")
    return macCheck(notaryAuth({ profile: options.profile, env: process.env }));
  if (command === "build") return build({ ref: "HEAD", ...options });
  if (command === "stage") return stage(options);
  if (command === "publish") return publish(options);
  console.log(
    `Arden macOS release pipeline (Apple Silicon)\n\n  node apps/desktop/scripts/release/macos.mjs check [--profile NAME]\n  node apps/desktop/scripts/release/macos.mjs build [--profile NAME] [--ref COMMIT] [--tag vX.Y.Z] [--output DIR]\n  node apps/desktop/scripts/release/macos.mjs stage VERSION --directory DIR\n  node apps/desktop/scripts/release/macos.mjs publish VERSION\n\nWithout --profile, build notarizes with APPLE_API_KEY (.p8 path), APPLE_API_KEY_ID and APPLE_API_ISSUER.\nBuild uses committed source only, in an isolated temporary directory. Stage uploads to staging/VERSION/ and publishes nothing;\npublish moves a staged version into the live feed. Both read R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.`
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
