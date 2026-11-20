# Build Arden with the Chromium frame sorter fix

Arden pins Electron 43.8.3 with Chromium 150.0.7871.250. The patch lets
Chromium deliver completed frames in order after the pending queue evicts an
older frame. The patch applies to the pinned source. A compiled runtime and
an isolated launch are still pending. Arden's default build uses official
Electron 43.8.3.

## Build the pinned runtime

Use a writable APFS volume for the checkout and build output. Allow ample
space for the source, dependencies, object files, linker output, and bundle.
Electron's macOS CI disables the ThinLTO cache for a fresh release build.
The pinned workflow reports about 100 GB of cumulative cache writes across
release links with the cache enabled. [Chromium macOS requirements](https://github.com/chromium/chromium/blob/main/docs/mac_build_instructions.md) · [Electron 43.8.3 macOS build configuration](https://github.com/electron/electron/blob/v43.8.3/.github/actions/build-electron/action.yml#L66-L85)

1. Install Xcode and `depot_tools` using the platform and tool setup in
   [Electron's GN build instructions](https://www.electronjs.org/docs/latest/development/build-instructions-gn).
2. In an empty build directory, clone the exact Electron tag and sync its
   dependencies.

   ```sh
   git clone --depth 1 --branch v43.8.3 https://github.com/electron/electron src/electron
   gclient config --name src/electron --unmanaged https://github.com/electron/electron
   gclient sync --with_branch_heads --with_tags
   git -C src/electron describe --tags --exact-match
   cat src/chrome/VERSION
   ```

3. Confirm the versions are `v43.8.3` and `150.0.7871.250`. Apply the patch
   after sync completes. Build for the host Apple Silicon architecture.

   ```sh
   cd src
   git apply --check /absolute/path/to/drain-frame-sorter-after-eviction.patch
   git apply /absolute/path/to/drain-frame-sorter-after-eviction.patch
   git diff --check -- cc/metrics/frame_sorter.cc
   gn gen out/ArdenRelease --args='import("//electron/build/args/release.gn") target_cpu="arm64" thin_lto_enable_cache=false'
   ninja -C out/ArdenRelease electron
   ```

## Verify an isolated launch

Record the Electron tag and the SHA-256 of the patch and built Electron
framework. Use the build directory containing `Electron.app` as
`ELECTRON_OVERRIDE_DIST_PATH`. Keep the standard npm Electron installation for
its launcher metadata.

From the Arden checkout, start a fresh profile.

```sh
arden_verify_profile="$(mktemp -d /private/tmp/arden-electron-verify.XXXXXX)"
mkdir "$arden_verify_profile/data"
ARDEN_SKIP_DEV_SIGN=1 ELECTRON_OVERRIDE_DIST_PATH=/absolute/path/to/src/out/ArdenRelease \
  bun run --cwd apps/desktop dev --profile="$arden_verify_profile"
```

Verify that the development process runs the Electron executable under
`out/ArdenRelease` and starts the engine against the new profile. Open a
disposable chat and use normal scrolling, resizing, and hide/show while
recording a trace. Keep the trace, build log, and runtime hash with the
result. [Arden performance recording](../../README.md#agent-recording)

To test the packaged renderer, build a local directory with
`bun run build && bunx electron-builder --mac dir --arm64 --publish never --config.electronDist=/absolute/path/to/output`
from `apps/desktop`. Use the directory containing the unpacked runtime or its
matching Electron distribution archive. [electron-builder configuration](https://www.electron.build/v26/docs/api/electron-builder.interface.configuration/#electrondist)
