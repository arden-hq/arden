# Chromium frame sorter patch

Arden pins Electron 43.8.3, which uses Chromium 150.0.7871.250. This patch
drains completed frames in order when eviction advances the queue head.
It preserves the queue limit and uses Chromium's existing observer delivery.

The patch has been checked against the pinned Chromium source file. A patched
Electron binary has yet to be built and tested. The desktop build and release
continue to use the official Electron binary by default.

## Local build

1. Set up a clean Electron 43.8.3 checkout and finish syncing dependencies
   using the [Electron GN build instructions](https://www.electronjs.org/docs/latest/development/build-instructions-gn).
2. From the Electron build's `src` directory (Chromium), run
   `git apply --check /absolute/path/to/drain-frame-sorter-after-eviction.patch`
   and then `git apply /absolute/path/to/drain-frame-sorter-after-eviction.patch`.
   Build a release Electron for the target platform and architecture.
3. On macOS, use the directory containing the resulting `Electron.app` as
   `ELECTRON_OVERRIDE_DIST_PATH` when starting Arden in development. Electron's
   npm launcher expects its standard `path.txt` from the normal installation.
   Use a disposable development profile for the first launch.
4. To package the patched build, run the corresponding Arden distribution
   script from `apps/desktop` with `--config.electronDist=/absolute/path/to/output`.
   The output directory must contain the unpacked Electron build or the matching
   distribution archive. See [electron-builder's electronDist option](https://www.electron.build/v26/docs/api/electron-builder.interface.configuration/#electrondist).
   For example, an arm64 macOS local directory build uses
   `bun run dist:mac:arm64 --dir --publish never --config.electronDist=/absolute/path/to/output`.
