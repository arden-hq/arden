# Repo layout research

Date: 2026-11-07. Tags: [code] seen in repo or shipped files, [docs] official docs or blog, [inferred] my reading.
Raw surveys: [open-core-survey.md](open-core-survey.md), [agent-repos-survey.md](agent-repos-survey.md).

## Answer

The folder layout is good: engine in a public repo, apps in a private one, dependency one way.
The risk is the workflow, not the folders. No project I read uses a private-to-public submodule, and two-sided changes are where two-repo setups hurt.

## The fact that decides this

In ntrp, 602 of 5989 non-merge commits since 09-01 touched both the engine (`libs/`, `apps/server-ts`) and an app (`apps/desktop`, `apps/relay`, `apps/ios`). That is about 10%, or about 9 a day [code]. `git worktree list` shows 21 entries, including the main checkout [code].

With the submodule, each of those commits becomes: push an engine branch to the public repo, point the app at it, merge the engine, re-point, merge the app. Git's own manual also warns against many worktrees of a repo with submodules: "the support for submodules is incomplete" and "It is NOT recommended" (`man git-worktree`, BUGS) [docs].

## How the strong projects do it

| Approach | Who | Works when | Evidence |
|---|---|---|---|
| Closed app in its own repo, talks to the open engine through a protocol | Codex, Tailscale | The boundary is narrow and rarely moves | Codex desktop `package.json` has `app-server-types` and `app-server-manager`, and its build runs `generate-types.mjs` [code, shipped app]. Tailscale README: closed "GUI wrappers" use the open code [docs] |
| Two repos, private pins an exact public commit, bot bumps it | Sentry | You also build the bot and the cross-repo test | `bump-sentry-in-getsentry.yml` runs on every public merge; `getsentry-dispatch.yml` runs private tests on public PRs [code] |
| One repo, stripped public copy made by a bot | PostHog, GitLab | You want atomic changes | PostHog `foss-sync.yml` strips `ee/` on each push [code]. GitLab tests "as if FOSS" [code]. Their source repo is public too, unlike ours |
| Private repo is the source, a tool copies parts to public repos | Google (gVisor), Meta (React Native) | You want one source of truth and still take outside PRs | Copybara README: "maintaining a confidential repository and a public repository in sync". gVisor commits come from `gvisor-bot`, carry `PiperOrigin-RevId`, and include merged outside PRs. FBShipIt README: Meta copies "from our monolithic Mercurial repository to project-specific GitHub repositories". React Native commits carry `Differential Revision` [code] |
| Everything public in one repo, desktop included | opencode, Cline, Goose, Zed, Hermes | The UI is open too, so not us | Root listings [code] |

## What failed

- **GitLab, two repos (merged 2019).** "days of engineering time" went to busy work, and the flow was "proving to be inefficient" [docs].
- **Cal.com, submodules (dropped 2023).** The removal PR names `yarn.lock` differing by user and custom deploy scripts [code]. Their submodules pointed public to private, the opposite of ours. [inferred] Only the lockfile problem applies to us.
- **VS Code Copilot Chat.** A separate repo was archived and moved into `vscode` (`extensions/copilot`) [code]. The reason is not stated. [inferred] A split along a line both sides keep editing tends to merge back.

## Options for us

**Keep the submodule.** Needs a bump bot, a public-PR test of the app, a lockfile check, and a worktree setup for agents. The public repo stays the real home of the engine. Outside PRs work normally.

**One private repo, bot exports the public folders.** Keeps ntrp as is. A push copies an allowlist of paths to `arden`, after a gitleaks scan. Two-sided changes stay one commit, with one lockfile, one CI, and no worktree problem. Costs: the public history is bot commits, outside PRs must be copied back by hand, and the flow is private to public, the reverse of the 11-01 decision. A path allowlist makes a leak less likely but not impossible.

**Recommendation:** the export, at today's pace, with issues only and no outside PRs at first. This is an established pattern at the largest scale: Google and Meta both copy public projects out of private repos (see below). The evidence for it here is the two-sided commit rate and the GitLab failure. Codex supports only the issues-only part: "We do not accept external code contributions" [code]. It has no export that I could see, and its private repo is unread. The open code still earns trust, which was the reason to open it. Moving to the submodule later is possible when the engine slows down. [inferred]

**Owner preference, 2026-11-07:** a setup used by many people, not an unusual one. That points to two ordinary repos where the app takes the engine as a normal versioned dependency (npm package), as Tailscale's Android app does with its Go module [code]. No submodule, no copy bot. Cost: a change on both sides means release the engine, then update the app, about 9 times a day at today's pace. Not decided yet.

## Worth copying, either way

1. Say the dependency direction in an `ARCHITECTURE.md` (Cline, opencode) and enforce it. The engine still names `apps/desktop` and `apps/relay` in 5 source comments and in one test [code].
2. Split rules: root `AGENTS.md` for shared rules, nested ones per area (Mastra, Hermes).
3. Fast checks on PRs, full checks after merge (Codex).
4. Add `SECURITY.md`, `CONTRIBUTING.md`, PR-title lint and a CI workflow scan such as zizmor (Zed, uv, TanStack).
5. One lockstep release script instead of per-package versions (opencode, pi).

## Not worth doing now

- Renaming `libs/` to `packages/`. `packages/` is the common word, but Cline has `apps/`, and the rename gains nothing.
- nx. opencode, also Bun with Effect, uses turbo but no nx [code]. turbo is worth a look only if builds get slow. [inferred]
- A generated, committed protocol schema like Codex. Do it when an outside client exists.

## Problem found

`esceptico/arden` already exists: public, MIT, 68 stars, last pushed 2026-08-09, marked a historical prototype [code]. The new public repo can't use that name unless the old one is renamed. The "Initial commit" plan assumed a fresh repo. `arden-app` docs and links name `esceptico/arden`.

## Not checked

Private repos, including how Sentry's `getsentry` pins internally and what Codex's private monorepo looks like. Bump bots at Chromium, Grafana and Tailscale. Root listings only for Zed, Bun, Deno and uv.
