# Arden app

The private Arden products: the macOS desktop app, the iPhone app and the landing site. The agent server and its libraries are in the public engine repository (`arden-engine`); the app installs them from npm (`@arden-hq/*`). To change both at once, check the engine out next to this one as `../engine` and run `just engine local` (see `AGENTS.md`).

```bash
just install
just desktop
```

Run `just` to list every recipe. `just check` typechecks the desktop and the landing site, runs the CSS checks, then lints and checks formatting. `just build` builds the desktop app. `just release` starts a release (see `docs/releasing.md`).

| Path | What it is |
| --- | --- |
| `apps/desktop` | Electron desktop app |
| `apps/ios` | iPhone app |
| `landing` | The site at fromarden.com |
| `docs` | Release process and notes, copy rules, repo split |
| `patches` | Dependency patches |
| `third-party` | Notices for adapted outside material |
| `tooling` | Lint, CSS and baseline scripts |

`AGENTS.md` holds the rules for contributors and coding agents. The desktop app takes the engine packages from npm at an exact version. Renovate opens one pull request after each engine release.
