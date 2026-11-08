# macOS release scripts

These scripts build, sign, stage and publish the Apple Silicon release. They upload to the Cloudflare R2 bucket `arden-releases`. The live update feed is `https://downloads.fromarden.com/mac/<channel>/`. `docs/releasing.md` describes the whole flow and the bucket layout. Read it first.

## Normal path

1. Write `docs/releases/<version>.md` and commit it.
2. Run `just release` on a clean, current `main`. It picks the next version from the pull request labels, or you can pass one. It asks before it commits, tags and pushes.
3. The tag starts `.github/workflows/release.yml`. CI builds, signs and notarizes the app. It uploads the files to `staging/<version>/`. It runs the update smoke test on a clean Mac. Only if that passes, it moves the version into the live feed.
4. To go back, run `just release-rollback <version>`. It points the feed at an older staged version.

## Files

| File | What it does |
| --- | --- |
| `release.mjs` | `just release`: picks the version, checks the notes file, tags and pushes |
| `bump.mjs` | Sets the version in `apps/desktop/package.json` and `bun.lock` |
| `macos.mjs` | `check`, `build`, `stage` and `publish` for the macOS app |
| `update-smoke.mjs` | Installs a published version, updates it from the feed and reports each stage |
| `browser-engine.mjs` | Builds the pinned browser engine. See `third_party/agent-browser/README.md` |

## `macos.mjs` commands

```sh
node apps/desktop/scripts/release/macos.mjs check [--profile NAME]
node apps/desktop/scripts/release/macos.mjs build [--ref COMMIT] [--profile NAME] [--output DIR]
R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node apps/desktop/scripts/release/macos.mjs stage VERSION --directory DIR
R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node apps/desktop/scripts/release/macos.mjs publish VERSION
```

- `check` tests the tools and the signing and notarization credentials. It never prints a secret.
- `build` archives one commit into a temporary folder and builds it there. It does not touch your working copy or the normal build output. Output goes to `apps/desktop/release/<version>-arm64-<commit>/`. A non-empty output folder is refused. The build then verifies the app signature, the notarization ticket, Gatekeeper, the bundle version, the DMG and the update file hashes.
- `stage` checks the manifest and the checksums. It refuses a version that is already in the feed. It uploads only the allowed files to `staging/<version>/`. No client reads from there.
- `publish` checks every staged file, copies the files into `mac/<channel>/` and replaces the channel file last. It never replaces a different file with the same name.

Build output files: `Arden-<version>-arm64.dmg`, the `.zip`, their `.blockmap` files, `latest-mac.yml` (or `beta-mac.yml` for `X.Y.Z-beta.N` versions), `SHA256SUMS` and `release-manifest.json`.

## What you need

- An Apple Silicon Mac with Xcode tools, Node.js and Bun 1.3.10.
- A `Developer ID Application` certificate with its private key in the signing keychain.
- Notarization credentials saved with `xcrun notarytool store-credentials`. In CI, an App Store Connect API key is used instead (`APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`).
- For `stage` and `publish`: `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. CI holds the key. It never goes into a build.
- The release must not bundle a Google client. The build refuses one.

## Rules

- Never put a password or key in a script, a note or a log.
- The updater downloads in the background and installs on the next quit. A passing unit test does not prove that update and restart work. The update smoke test does.
- Intel is not supported yet.
