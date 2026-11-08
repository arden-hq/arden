# Releasing Arden

What the next release carries and what waits: [release-plan.md](release-plan.md). Update it
when a change lands on `main` or is deferred; move the shipped section out when you release.

## How to release

On `main`, clean and up to date:

1. **Write the release notes** `docs/releases/<version>.md` (the version `just release`
   will pick; it names it if you are unsure) from `git log v<last version>..main` and
   [release-plan.md](release-plan.md)'s "Next release" section. Leave `draft: true` in
   for the owner to review; they remove it and commit the file.
2. **Time the new migrations on a copy of the owner's database** (the release agent does
   this; never on `~/.arden` itself):
   `(cd apps/server-ts && bun run build && node scripts/perf-migrate.mjs <copy of arden.db>)`.
   Pass a copy, or the path with Arden quit: the script clones the file (and its `-wal`)
   into a scratch directory and migrates only the clone. It sets the clone's
   `user_version` back to the last release tag's migration (`--tag vX.Y.Z` or `--from N`
   to choose another), runs every newer migration, prints each one's time, and exits 1
   when any single one takes over 2 s (`--max-ms`). Each migration runs before Arden
   opens, in one transaction, while the window says "Updating Arden's data…", so a slow
   one is a slow first start for everyone: keep the migration to schema and cheap work,
   and move the heavy row work into a background backfill (AGENTS.md, "Database
   changes"). If the database already holds the new migrations (the owner runs `main`), one
   that is not idempotent fails; use a database the released app last opened.
3. `just release` (it asks before doing anything). It refuses while the notes file is
   missing, breaks the format, names another version, is still a draft or is not
   committed; `bump.mjs` and the release build refuse the same.

**Release notes format.** What the app shows as "What's new" after the update, so it is
written for users: plain sentences, no commit hashes, no internals.

```
---
version: 1.0.8
date: 2026-10-04
draft: true            # optional; remove after review
---

## New
- A scheduled check can stop itself once the work is done.

## Fixed
- A Task's "report" link opens the saved report.
```

`## New` before `## Fixed`, either may be left out, 3–6 bullets in all, one line of at
most 160 characters each. The rules live in `apps/desktop/electron/release-notes.cjs`
(tests: `scripts/release/release.node-check.mjs`). The release build puts the sections
into `<channel>-mac.yml` as `releaseNotes` (electron-updater hands them to the app that
is updating, as `UpdateInfo.releaseNotes`; the Update pill previews them) and ships every
finished (non-draft) file up to the version inside the app as
`Contents/Resources/release-notes/<version>.md`, so the running version shows its own notes
and the Arden menu's What's new lists the history.

- **Version** changes only in a `release: vX` commit (tag `vX`, pushed atomically). Dev
  builds show `<version>-dev+<short sha>`; releases show `<version> (<short sha>)`.
- **Next version:** `just release X.Y.Z` (or `X.Y.Z-beta.N`, must be newer) sets it. Else
  the biggest `release:` label since the last tag (none = patch): a beta stays a beta
  (patch = `beta.N+1`, minor/major = next X.Y.Z `beta.1`); a stable bumps plain X.Y.Z.
  `just release 1.0.1` is the switch from beta to stable.
- **Channels:** `X.Y.Z` → `mac/latest/`, `-beta.N` → `mac/beta/`. A stable release also
  goes to the beta feed (unless it offers a newer beta): that moves beta installs to
  it, and from then on they read `mac/latest/`, which never holds a beta.
- **CI** (Actions → Release) builds, signs, notarizes, stages, smoke-tests the update
  from the live version (the first stable: from the live beta) and publishes only if
  that passes. A failed run publishes nothing: fix forward.

**Labels.** A PR into `main` that changes `apps/` or `libs/` needs exactly one of
`release: major`, `release: minor`, `release: patch`, `release: none` (checked by
`.github/workflows/release-label.yml`). Docs- or landing-only PRs need none.

**Roll back.** `just release-rollback <previous version>` pushes `publish-v<version>`
and the Release workflow's publish job switches the feed back (details below).

## Rules

- **One product version:** `apps/desktop/package.json`. electron-builder stamps it into
  the app, the desktop hands it to its server, and `just server` passes the same one.
  Every other workspace version (`0.1.0`) is a package detail, never shown.
- **Format:** `X.Y.Z` for a stable release, `X.Y.Z-beta.N` for a prerelease. Nothing
  else (no `-rc`, `-alpha`, build metadata): the release script refuses it.
- **Channel follows the version:** `-beta.N` builds write and read `beta-mac.yml`;
  stable builds write and read `latest-mac.yml`, and also write `beta-mac.yml` (the
  same text) for the beta feed. Beta installs accept newer stable releases; stable
  installs never see betas.
- **Compatibility numbers are separate:** `daemonHandshake.protocolVersion` /
  `schemaVersion` (libs/protocol) change only when the desktop–server contract does.
- **Never reuse a version.** A broken release is fixed by a higher one, never by
  replacing published files: `publish` refuses to overwrite a versioned file with
  different contents, and `stage` refuses a version already in the feed.
- **No downgrades over the same data.** The server records the newest app version
  that opened `~/.arden` (`app-version.json`) and refuses to start under an older one;
  the desktop names the version to install. Development runs (`0.0.0-dev`) neither
  record nor check.
- **Database changes are numbered migrations, run at startup.** The database records
  its schema version in `PRAGMA user_version`. Before storage opens, the server runs
  every migration in `apps/server-ts/src/persistence/migrations/` above that version,
  each in one IMMEDIATE transaction that also sets the version, so a migration lands
  whole or not at all. There are no backups. The migrations take the database to
  themselves: startup refuses while another process has the file open. A database at
  a higher version than the build knows is refused like data a newer Arden opened.
  Version 0 predates numbered migrations: it reaches version 1 (the baseline) through
  the old schema transitions (`apps/server-ts/src/persistence/schema/transitions.ts`),
  which nothing consults once a database is at 1 or above. Storage then checks the
  live schema against the schema sections exactly and names any difference. The
  desktop gives a launch that reports migrating (`schema_conversion_started`) 30
  minutes instead of the usual 60 s startup budget.
- **What the user sees when a migration fails.** The failed migration rolls back and
  the server refuses to start with `schema_convert_failed`; migrations before it stay
  committed. The desktop does not retry. A dialog says "Arden couldn't update your
  data to this version. The update was rolled back, so your data is unchanged.
  Contact support."; the Home page says the same, and the tray reads "Service: data
  update failed".

## Where releases live

Cloudflare R2 bucket `arden-releases` (account `b146979a7460f9a43e40a3ef9e10faa5`),
uploaded through its S3 API (`https://b146979a7460f9a43e40a3ef9e10faa5.r2.cloudflarestorage.com`,
region `auto`) and served publicly at `https://downloads.fromarden.com/`.

```
staging/<version>/                 uploaded, not live (CI writes here)
  Arden-<version>-arm64.dmg|.zip   + .dmg.blockmap, .zip.blockmap
  <channel>-mac.yml, SHA256SUMS, release-manifest.json (a stable one also beta-mac.yml)
mac/<channel>/                     the live feed, channel = latest | beta
  Arden-<version>-arm64.zip        every published version, never replaced
  Arden-<version>-arm64.zip.blockmap, .dmg, .dmg.blockmap
  Arden-latest-arm64.dmg           the download-page link, newest published DMG
  <channel>-mac.yml                what installs update to; switched last
```

Installed apps read `https://downloads.fromarden.com/mac/<channel>/<channel>-mac.yml`
(electron-updater's generic provider; `releaseFeedUrl` in
`apps/desktop/electron/release-channel.cjs`, which the build also stamps into the
app's `app-update.yml`). The download page links
`https://downloads.fromarden.com/mac/latest/Arden-latest-arm64.dmg` (betas:
`mac/beta/`). Staging is not secret: anyone who guesses a version can fetch it.

## What the Release workflow does

1. **macos** (macos-26) builds the tagged commit, refuses a tag that is not
   `v<apps/desktop version>`, signs with the Developer ID, notarizes with the API key,
   verifies (signature, stapling, Gatekeeper, updater metadata, hashes), and runs `macos.mjs stage <version>`, which uploads them to
   `staging/<version>/` (a version already in the feed is refused).
2. **smoke** runs `.github/workflows/update-smoke.yml` with `staged: <version>`: FROM is
   what `mac/<channel>/<channel>-mac.yml` offers now (for the first stable release,
   with no live stable yet, the live beta), TO the staged build. FROM is started with
   `ARDEN_UPDATE_FEED=https://downloads.fromarden.com/staging/<version>/` and
   `ARDEN_UPDATE_FEED_ALLOW=1`, so its updater reads the staged file of its own
   channel. With nothing live to update from the smoke is skipped with a warning.
3. **publish** (only after the smoke passed, or alone on a `publish-v*` tag) moves the
   staged files into the live feed with the R2 key from CI secrets (the key never leaves
   CI). It checks every staged file against the staged manifest, copies the versioned
   files into `mac/<channel>/`, checks the zip now in the feed against the channel file's
   sha512, then switches `Arden-latest-arm64.dmg` and finally `<channel>-mac.yml`.
   A failure before the last step leaves the feed on the previous version. A stable
   version then does the same in `mac/beta/` with `beta-mac.yml`, unless the beta feed
   offers a newer beta (`publishChannels` in `macos.mjs`).

Touch ID passkeys in the browser need the keychain group
`95656N7448.com.arden.desktop.webauthn`, which macOS grants only with a provisioning
profile. Every release embeds the Developer ID profile
`apps/desktop/electron/signing/arden-developer-id.provisionprofile` ("Arden macOS
Developer ID" in the Apple Developer portal, valid until 2044) and adds the keychain
entitlements. The build refuses a profile that no longer grants them or has expired.

A release Mac can build and stage without CI:
`node apps/desktop/scripts/release/macos.mjs build --profile <notary-profile> --ref v<version> --tag v<version>`,
then `stage <version> --directory <build output>` (see `apps/desktop/scripts/release/README.md`).

## Smoke-test the update on a clean Mac

Every release runs it before publishing (above). By hand, after a publish:
`just release-smoke <FROM>` (e.g. `just release-smoke 1.0.1-beta.3`) pushes a
`smoke-v<FROM>` tag and updates FROM to what the live feed offers now.
`.github/workflows/update-smoke.yml` (macos-26, no secrets) runs
`apps/desktop/scripts/release/update-smoke.mjs` on a fresh runner:

1. **plan** reads FROM and TO (`plan-staged <TO>` in a release, `plan <FROM>` for a
   `smoke-v` tag) and fails when TO is not newer than FROM.
2. **install FROM** downloads `mac/<channel>/Arden-<FROM>-arm64.dmg`, checks the app in it
   (`codesign --verify --deep --strict`, `spctl` says "Notarized Developer ID", version
   FROM) and copies it to `/Applications`.
3. **download TO** opens it (no `~/.arden` yet, so the onboarding gate shows), waits for
   the server's `ready` record in `~/.arden/logs/server.jsonl`, then for the updater's
   `~/Library/Caches/<updaterCacheDirName>/pending/` (the name comes from the app's
   `app-update.yml`) to hold TO's zip at the feed's size and sha512.
4. **quit installs TO** quits it with an Apple Event (like Arden › Quit), waits for the
   process and Squirrel's ShipIt to finish, and checks `/Applications/Arden.app` is TO and
   still passes codesign and Gatekeeper.
5. **TO starts over FROM's data** relaunches it, waits for a `ready` record from TO,
   keeps it up 40 s and checks `~/.arden/app-version.json` holds TO.

Every stage takes a screenshot; the artifact `update-smoke-<tag>` keeps them for one day (its upload may fail without failing the run) with
the main-process output, `~/.arden/logs`, ShipIt's logs and any crash reports, and the job
summary lists FROM → TO with each stage's result. To run it again after publishing
another version, re-run the workflow run of that tag from GitHub (a pushed tag cannot be
pushed again). The job gives the app an unlocked default keychain so Chromium's
safe-storage key needs no password. It cannot answer other prompts: a "Quit Arden?"
dialog (the quit could not confirm work is idle) or a keychain access prompt shows up in
the screenshots and fails the stage on its timeout. The DMG is downloaded with curl, so
it carries no quarantine flag: the first-launch Gatekeeper dialog a user sees is not
exercised (`spctl` checks the same verdict). Unit tests of its pure parts:
`node --test apps/desktop/scripts/release/update-smoke.node-check.mjs`.

## Roll back

Publish the previous version again: `just release-rollback <previous version>`. Its
versioned files are already in the feed and its staging copy is still there, so this
only switches `Arden-latest-arm64.dmg` and `<channel>-mac.yml` back. New installs and
installs that have not yet updated get the previous version; installs that already
updated stay on the bad one (the updater never downgrades, and the server refuses older
app versions over newer data), so ship the fix as a higher version.

## CI secrets (repository settings → Secrets → Actions)

`tooling/release/set-release-secrets.sh` sets the seven signing and publishing secrets.
Set the two app configurations separately from their approved OAuth client JSON files;
never upload the GitHub App private key. Release builds refuse missing app configurations.

| Secret                 | Holds                                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| `CSC_LINK`             | Developer ID Application certificate + private key, `.p12`, base64      |
| `CSC_KEY_PASSWORD`     | The `.p12` password                                                     |
| `APPLE_API_KEY`        | App Store Connect API key, the `.p8` file's text                        |
| `APPLE_API_KEY_ID`     | That key's ID                                                           |
| `APPLE_API_ISSUER`     | The issuer ID of the App Store Connect team                             |
| `R2_ACCESS_KEY_ID`     | Access key ID of the R2 API token with write access to `arden-releases` |
| `R2_SECRET_ACCESS_KEY` | That token's secret access key                                          |
| `ARDEN_SLACK_OAUTH_CLIENT_JSON` | Arden Slack app OAuth client ID and secret as JSON |
| `ARDEN_GITHUB_OAUTH_CLIENT_JSON` | Arden Desktop GitHub App OAuth client ID and secret as JSON |

## Test an update locally (no publishing)

A packaged app reads a local feed when started with both `ARDEN_UPDATE_FEED=<url>` and
`ARDEN_UPDATE_FEED_ALLOW=1` (either alone is ignored). Squirrel only installs an update
signed by the same Developer ID as the running app, so both builds must be real signed
builds.

1. On a throwaway local branch, bump to version A (e.g. `1.0.1-beta.1`) and build it:
   `node apps/desktop/scripts/release/macos.mjs build --profile <notary-profile>`.
   Bump again to B (`1.0.1-beta.2`) and build that. Delete the throwaway tags afterwards
   (`git tag -d`); never push them.
2. Serve B's release directory (it holds `beta-mac.yml`, the zip and its blockmap):
   `cd apps/desktop/release/<B-dir> && python3 -m http.server 8123 --bind 127.0.0.1`
3. Install A into /Applications from its DMG, then start it from a terminal:
   `ARDEN_UPDATE_FEED=http://127.0.0.1:8123/ ARDEN_UPDATE_FEED_ALLOW=1 /Applications/Arden.app/Contents/MacOS/Arden`
   The terminal shows `[arden updater] using local update feed …`.
4. About 15 s after launch the background check finds B and downloads it quietly: the
   tray and the app menu offer **Update to B…**, the Arden menu (bottom left) row reads
   **Update to B**; once downloaded, **Restart to Update to B**. The
   http.server log shows `GET /beta-mac.yml` and the zip. Background checks never open a
   dialog. For a manual check, relaunch A with B's download cleared
   (`~/Library/Caches/arden-updater`) and choose **Check for Updates…** right away: the
   row spins, then counts **Updating… N%**, then **Restart to update to B**, and a dialog
   "Arden B is ready" offers **Restart now** / **Later**.
5. Start a chat that keeps working, then:
   - **Restart to Update** / the row / **Restart now** → "Arden will update when work is idle."; nothing restarts.
   - Quit Arden (confirm "Quit Arden") → it quits **without** installing; relaunch (with the
     env vars) is still A, and the update is offered again.
6. With nothing running, quit normally → relaunch shows B (Arden › About, or tray
   **Check for Updates…** → "You’re up to date!" dialog). Repeat once more from A using
   **Restart to Update** instead of quit.
7. Data checks after each update: chats, Spaces, Tasks and settings all present; the
   server log shows no storage error; `~/.arden/app-version.json` holds B. Launching A
   again over this data must refuse with "This data was last opened by Arden B…".
   If B changes the schema, B converts the data at its first launch and
   `~/.arden/backups/` holds the copy it took first; the server log shows
   "Converted the database schema".
