# agent-browser engine

The browser engine that Arden's agent uses to drive web pages. It is the upstream project `agent-browser` with one patch. The upstream license is in `LICENSE`.

## Files

- `NOTICE` records Arden's change to the upstream snapshot code. `darwin-arm64.json` records the published ARM64 binary (size and SHA-256).
- `source.json` pins the upstream repository, the commit, the Arden version and the Rust version.
- `nested-frames.patch` keeps frame identity when a snapshot expands nested frames, with set limits on depth and work. Frames a page marks `role="presentation"` or `role="none"` (Chromium reports them as `IframePresentational`; Stripe marks its card frames so) are expanded like any frame, under the same limits. It also makes an intercepted ref action scroll to the center once, then require a clear target before it acts.

## Frame limits

Research on other agents' browsers (2026-11-17) found none that filters ad or decoration frames out of the page snapshot; they cap depth and count instead. Playwright includes frames with no frame limits [docs]; browser-use leaves cross-site frames off by default, 100 frames, depth 5 [docs, search snippet]; BrowserGym merges all frames but skips presentation ones [code]. Arden keeps depth 8 and 32 frame attempts per snapshot.

## Build the engine

The macOS ARM64 binary is built apart from app packaging:

```sh
rustup toolchain install 1.89.0 --profile minimal
node apps/desktop/scripts/release/browser-engine.mjs /tmp/arden-browser-engine
```

The script checks the source commit, applies the patch and runs the upstream tests. It builds with the locked Cargo graph. It writes the binary and a provenance manifest. It leaves out the upstream dashboard. The normal app signing step signs the bundled binary.

## Publish a new engine

1. Push a tag named `agent-browser-<version>`, where `<version>` is the `version` in `source.json`.
2. The workflow `.github/workflows/browser-engine.yml` uploads the artifact to the release bucket. It refuses to replace a revision with different bytes. It checks the public download. It does not publish an app or change the update feed.
3. Download that artifact and smoke-test it.
4. Update its URL, size and SHA-256 in `apps/desktop/electron/agent-browser-manifest.cjs`.

Other platforms keep their upstream revisions until someone builds and checks them.

For development, `just app` installs the engine (`node scripts/agent-browser-builder.cjs --install-dev`).
