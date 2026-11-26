import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseJson, readJsonFile } from "../../../../tooling/json-edge.mjs";
import { PLATFORM, ARCH, RELEASE_CHANNEL } from "../../../../tooling/node-values.mjs";
import {
  KEYCHAIN_ACCESS_GROUP,
  RELEASE_FILE_NAME,
  NOTARY_AUTH_KIND,
  bucket,
  builderYaml,
  capture,
  finishedReleaseNotes,
  identity,
  parseReleaseNotes,
  releaseFeedUrl,
  releaseNotesBody,
  releaseNotesFile,
  releaseNotesProblem,
  repository,
  run,
  signingName,
  team
} from "./release-context.mjs";
import {
  assertNoBundledGoogleClient,
  assertReleaseTag,
  expectedAssets,
  releaseVersion,
  sha256
} from "./release-manifest.mjs";
import { publish, stage } from "./release-publish.mjs";

const BUN_VERSION = "1.4.4";
const BUNDLE_IDENTIFIER = "com.arden.desktop";

const MACOS_COMMAND = Object.freeze({
  stage: "stage",
  publish: "publish",
  check: "check",
  build: "build"
});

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
  auth.kind === NOTARY_AUTH_KIND.profile
    ? ["--keychain-profile", auth.profile]
    : ["--key", auth.path, "--key-id", auth.id, "--issuer", auth.issuer];

const notaryEnv = (auth) =>
  auth.kind === NOTARY_AUTH_KIND.profile
    ? { APPLE_KEYCHAIN_PROFILE: auth.profile }
    : { APPLE_API_KEY: auth.path, APPLE_API_KEY_ID: auth.id, APPLE_API_ISSUER: auth.issuer };

function macCheck(auth) {
  if (process.platform !== PLATFORM.darwin || process.arch !== ARCH.arm64) {
    throw new Error("The first release target is Apple Silicon; use a native arm64 Mac");
  }
  const identities = capture("security", ["find-identity", "-v", "-p", "codesigning"]);
  if (!identities.includes(identity))
    throw new Error(`Signing identity not available: ${identity}`);
  run("xcrun", ["--find", "notarytool"]);
  run("xcrun", ["--find", "swiftc"]);
  if (capture("bun", ["--version"]) !== BUN_VERSION) throw new Error("Install Bun 1.4.4");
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

async function verifyLooseSignatures(app) {
  const resources = path.join(app, "Contents", "Resources");
  const llama = (await readdir(path.join(resources, "server", "llama"))).filter(
    (name) => name !== RELEASE_FILE_NAME.license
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

async function passkeySigning({ desktop, temporary }) {
  const profile = path.join(desktop, "electron/signing/arden-developer-id.provisionprofile");
  if (!KEYCHAIN_ACCESS_GROUP.startsWith(`${team}.`))
    throw new Error("The passkey keychain group must belong to the signing team");
  const granted = parseJson(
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

export async function build({ ref, profile, output, tag }) {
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
    const pkg = await readJsonFile(path.join(desktop, "package.json"));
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
      await readJsonFile(path.join(desktop, "dist/google-oauth-client.json"))
    );
    for (const app of ["slack", "github"])
      run("node", [`scripts/stage-${app}-oauth.mjs`, "--required"], { cwd: desktop, env });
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
      await readJsonFile(path.join(desktop, "dist/google-oauth-client.json"))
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
      if (packaged !== staged || parseJson(packaged) === null)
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
        BUNDLE_IDENTIFIER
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
    if (channel === RELEASE_CHANNEL.latest)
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
  if (command === MACOS_COMMAND.stage || command === MACOS_COMMAND.publish) {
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
  if (command === MACOS_COMMAND.check)
    return macCheck(notaryAuth({ profile: options.profile, env: process.env }));
  if (command === MACOS_COMMAND.build) return build({ ref: "HEAD", ...options });
  if (command === MACOS_COMMAND.stage) return stage(options);
  if (command === MACOS_COMMAND.publish) return publish(options);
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
