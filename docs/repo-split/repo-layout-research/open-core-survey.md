# Open core next to closed code: how nine products attach them

Research only, dated 2026-11-07. Tags: [code] seen in repo files, [docs] seen in official docs or blog, [inferred] my reading. Private repos cannot be read; what I say about them is [inferred] from the public side.

## Summary for Arden

Our plan is the private repo (`arden-app`) holds the public repo (`arden`) as a submodule at `engine/`, with changes flowing public to private. Two real-world patterns match it: Sentry (private `getsentry` checks out public `sentry` at a pinned SHA, a bot bumps it) and Tailscale-Android (a consumer repo pins the public Go module, with human "bump OSS" commits). Neither uses a submodule. Both pin by exact commit.

Every project that needs the closed side to compile and test against the open side every day built tooling for it. Sentry has a bump bot plus a PR-to-private test dispatch. GitLab built an "as-if-foss" job. Mattermost and Grafana check the private repo out as a sibling directory. Projects that did not (Cal.com, GitLab before 2019) hurt.

---

## 1. Tailscale (open client, closed Mac/Windows/iOS GUI wrappers, closed control server)

1. Attachment [docs]: the open repo `tailscale/tailscale` holds the Go engine (`tailscaled`, CLI). README: "The macOS, iOS, and Windows clients use the code in this repository but additionally include small GUI wrappers. The GUI wrappers on non-open source platforms are themselves not open source." https://github.com/tailscale/tailscale/blob/main/README.md
2. Direction [docs]: closed GUI wrappers depend on the open module. Open code never references closed code. Android's GUI is open in a separate repo, `tailscale/tailscale-android`, which depends on the open repo. Its `go.mod` pins `tailscale.com v1.105.0-pre.0.20261106233810-46f938791d5d`, a pseudo-version commit pin [code]. https://github.com/tailscale/tailscale-android/blob/main/go.mod
3. Cross-side change [code]: Android bumps are human PRs titled "android: bump OSS (#939)" that touch only `go.mod` and `go.sum`, signed off by an engineer. Ten of the latest 60 commits are bumps. I saw no bump bot in its workflows (android.yml, go_mod_tidy.yml, integration-test.yml, license-headers.yml). I did not search for one elsewhere.
4. CI [code]: tailscale-android runs integration tests against the pinned OSS only. How the closed Mac/Windows/iOS repos test is unknown (private).
5. Changed approach [docs]: the founders "started developing Tailscale in a closed source repository", then opened it. https://tailscale.com/blog/opensource
6. Policy and licence [docs/code]: "we release open source clients for open source operating systems"; closed GUIs for closed OSes. Open code is BSD-3-Clause [code]. The boundary is simply separate repos.
Control server: closed; not studied (no public evidence read).

## 2. VS Code / Code - OSS

1. Attachment [docs]: not a submodule. Microsoft builds the product from the MIT repo by layering a `product.json` overlay (names, marketplace URLs, telemetry keys, update URL), static assets, and "small amounts of proprietary code" (parts of Remote Development, a native module). https://github.com/microsoft/vscode/wiki/Differences-between-the-repository-and-Visual-Studio-Code
2. Direction [docs]: the closed build contains the open code. The open repo's own `product.json` is the "Code - OSS" variant [code] https://github.com/microsoft/vscode/blob/main/product.json
3. Cross-side change [docs]: stated principle: keep everything open; whatever is not open "must be cleanly separated" so the repo still builds a working editor. The closed build repo is private and was not read.
4. CI of the pair: could not check.
5. Changed approach [code/docs]: Copilot Chat was a separate public repo (open-sourced 2025-06-30). `microsoft/vscode-copilot-chat` is now archived with the note "This project has been moved into the main VS Code repository". The code now lives in `extensions/copilot` in `microsoft/vscode`. A repo split was reversed into the one repo. https://github.com/microsoft/vscode-copilot-chat ; https://code.visualstudio.com/blogs/2025/06/30/openSourceAIEditorFirstMilestone
6. Licence: MIT for the repo, a Microsoft product licence for the distribution [docs]. The boundary is a per-build config overlay, not code scanning.

## 3. Chromium / Chrome

1. Attachment [code]: gclient `DEPS` lists a private nested checkout `'src/internal'` from `chrome/src-internal.git`, plus `src/agents/internal`, with `'condition': 'checkout_src_internal or checkout_src_internal_infra'`. Default is `'checkout_src_internal': False`. https://github.com/chromium/chromium/blob/main/DEPS (lines ~128-140, ~3345)
2. Direction [code]: the public tree is the root. The private repo is nested into it by condition. A GN arg `is_chrome_branded` (default false: "true means official Google Chrome branding (requires extra Google-internal resources)") and `enable_src_internal` gate build files. https://github.com/chromium/chromium/blob/main/build/config/chrome_build.gni
3. Cross-side change [code]: `src_internal_revision` is a variable in the public `DEPS`, so the private side is pinned by SHA from the public root. Bump automation: not searched. Public `DEPS` also has a `LINT.IfChange` marker tying it to a Cronet gn2bp file, so cross-file consistency is lint-enforced.
4. CI [inferred]: Google's bots run both configs; not visible.
5. Changes of approach: none found (not searched deeply).
6. Licence [docs]: BSD for Chromium. The boundary is the `DEPS` condition: a public clone never fetches the private repo. https://chromium.googlesource.com/chromium/src/+/main/docs/chromium_browser_vs_google_chrome.md (differences only; it does not describe the build mechanics)

## 4. Sentry (`getsentry/sentry` public, `getsentry/getsentry` private)

1. Attachment [code]: separate repos, no submodule. The private repo expects the public one as a sibling checkout: "For getsentry/bin/bump-sentry, sentry needs to be at ../sentry relative to getsentry." https://github.com/getsentry/sentry/blob/master/.github/workflows/bump-sentry-in-getsentry.yml
2. Direction [code/inferred]: getsentry imports sentry. `src/sentry/conf/server.py` has comments such as "When adding a new key here BE SURE to configure it in getsentry" and "Necessary for getsentry to define custom consumers" (extension points that the public side keeps for the private side).
3. Cross-side change [code]: the public workflow `bump-sentry-in-getsentry.yml` runs on every push to `master`, checks out getsentry with a GitHub App token, runs `python -m bin.bump_sentry <sha>` and pushes to getsentry `master`, retrying 5 times. So private always pins an exact public SHA and is bumped by bot on every public merge.
4. CI [code]: `getsentry-dispatch.yml` on each public PR (label "Trigger: getsentry tests" for forks) uses an App token to dispatch getsentry test suites against the PR's merge commit, with selective tests chosen from changed files. https://github.com/getsentry/sentry/blob/master/.github/workflows/getsentry-dispatch.yml
5. Changed approach: not studied.
6. Licence [code]: public repo is FSL-1.1-Apache-2.0 (`LICENSE.md`). Boundary is the repo split. [inferred] Private-only code is billing and SaaS parts.

## 5. Grafana (OSS `grafana/grafana`, private `grafana/grafana-enterprise`)

1. Attachment [code]: the enterprise repo is checked out as a sibling (`../grafana-enterprise`). A generator script `scripts/ci/generate-enterprise-imports` takes `-enterprise ../grafana-enterprise` and writes `pkg/extensions/enterprise_imports.go` (build tag `never`) so `go.mod` keeps the dependencies enterprise needs. Go build tags `enterprise`/`pro` pick files. The Makefile passes `-tags enterprise` "if it is linked in" (`devenv/frontend-service/build-grafana.sh`).
2. Direction [code]: the enterprise build is a superset that overlays files onto the OSS tree. `pkg/server/doc.go`: "wireexts_enterprise.go ... is located in the grafana-enterprise repo and synced via enterprise-to-oss." OSS carries stubs: `pkg/extensions/main.go` has `var IsEnterprise bool = false`. https://github.com/grafana/grafana/blob/main/pkg/server/doc.go
3. Cross-side change [code]: docs tell contributors to make "a PR with the corresponding changes in the `grafana/grafana-enterprise` repository" for Go upgrades (`contribute/backend/upgrade-go-version.md`). Also `.github/workflows/sync-mirror-event.yml` dispatches a sync to a mirror on each push to `main` and `release-*`. Mirror direction is not shown by the file; the private side is not readable.
4. CI: OSS CI runs the OSS build. Enterprise CI is private, unknown.
5. Changed approach [code]: the doc.go comment says Enterprise will import `bootstrap/wire` "in later migration steps": a refactor under way to share a core wire graph instead of copying. Why: not stated.
6. Licence [code]: AGPL-3.0 default, Apache-2.0 for listed directories (`LICENSING.md`). Boundary is the build tag and what files exist.

## 6. Mattermost (public `mattermost/mattermost`, private `mattermost/enterprise`)

1. Attachment [code]: sibling checkout. `server/Makefile`: `BUILD_ENTERPRISE_DIR ?= ../../enterprise`; if the directory exists the build sets `BUILD_TAGS += enterprise` and `go work use $(BUILD_ENTERPRISE_DIR)` (a Go workspace). `server/main.go` has a blank import of `server/v8/enterprise`. `server/enterprise/external_imports.go` (tag `enterprise`) blank-imports `github.com/mattermost/enterprise/{ldap,saml,cluster,compliance,...}`; their `init()` registers implementations. https://github.com/mattermost/mattermost/blob/master/server/enterprise/README.md
2. Direction [code]: the public side declares interfaces in `server/einterfaces/*.go`; private packages implement and register them. Public references private only behind a build tag.
3. Cross-side change [inferred]: one dev checks out both side by side; `make golangci-lint` lints the enterprise dir too when present. Release pins `BUILD_HASH_ENTERPRISE` = git HEAD of the peer dir.
4. CI [code]: public workflows exclude `./enterprise/*` from the Team test list but have an `EE_PKGS` list for `./enterprise/` (`server-test-template.yml`). I did not find the checkout of the private repo in the public workflows I grepped, so private-pair CI is [inferred] to be private.
5. Changed approach [code]: Makefile line: "Clean up the old means of importing enterprise source" (deletes `channels/imports/imports.go`). Also a third tier was added: source-available code in `server/enterprise` with tag `sourceavailable`, set automatically for `BUILD_NUMBER=dev`. Why: not stated.
6. Licence [code]: `LICENSE.txt` (MIT binaries per README) plus `LICENSE.enterprise` / `server/enterprise/LICENSE` "Source Available License". Boundary is directory plus build tag.

## 7. Cal.com (failed submodule approach; later full split)

1. Attachment history [code]: private submodules added Feb 2022 ("Added API private submodule (#1958)", website #1962, admin #2554 then renamed console). Removed by `8d078564d "Bye bye submodules (#6585)"` on 2023-01-20. https://github.com/calcom/cal.com/commit/8d078564d
2. Direction [code]: the public monorepo held the private apps as submodules at `apps/api`, `apps/console`, `apps/website`. Public pointed at private.
3. Why they dropped it [code, PR body]: "This gets rids of private submodules by default... We will remove `.gitmodules` from the main repo to avoid public users to auto-initialize it." Replacement: opt-in `git-setup.sh api console website`, a `preinstall` hook that runs it. Stated downsides: "`yarn.lock` will be different between free, enterprise and core team members" and "Requires custom scripts for deploying modules in Vercel." https://github.com/calcom/cal.com/pull/6585 . Handbook page "Git Private Submodules" says the aim was to avoid making it easy for a copycat to clone the repo [docs, via search summary; the page itself redirected to a login so I could not read it].
4. Current state [docs]: on 2026-04-15 Cal.com moved its commercial product to a private repo and renamed the public repo `calcom/cal.com` to `calcom/cal.diy` (MIT, enterprise code removed). Sync method per their post: a private branch "stayed synced with the public repository's main branch"; they diffed it to find and remove commercial code; fixes cherry-picked across repos; secrets for Google/Stripe tests provisioned separately. The private repo has 62 workflows vs 53 public. https://cal.com/blog/cal-diy-open-source-to-closed-source ; reported reasons (AI tools, exposed code) via https://alternativeto.net/news/2026/4/cal-com-is-going-closed-source-with-a-major-shift-in-its-license-strategy/ (secondary). The cal.com blog itself gives no direct reason.
5. Note: the repo path `calcom/cal.com` on GitHub now resolves to the community edition README ("Cal.diy").
6. Licence: was AGPL with a commercial `ee` licence; now MIT public / closed private. I did not verify the old `ee` folder licence text.

## 8. GitLab (CE/EE)

1. Attachment [docs/code]: single repo with `ee/`. Before 2019, two repos (`gitlab-ce`, `gitlab-ee`). Public mirror `gitlabhq/gitlabhq` = "GitLab CE Mirror" with `ee/` removed [code: no `ee` directory in its root listing; description from API].
2. Direction [docs]: EE extends and modifies CE code; closed `ee/` sits inside the same tree. https://about.gitlab.com/blog/merging-ce-and-ee-codebases/
3. Cross-side change: now one MR in one repo; a merge train syncs it to `gitlab-foss`.
4. CI [code]: `.gitlab/ci/as-if-foss.gitlab-ci.yml` creates an `as-if-foss/<branch>` branch in the FOSS repo (clone FOSS, replace tree, same steps as the sync) and runs the pipeline there, triggered by label `pipeline:run-as-if-foss`. So every change is tested with `ee/` removed. https://gitlab.com/gitlab-org/gitlab/-/blob/master/.gitlab/ci/as-if-foss.gitlab-ci.yml
5. FAILED two-repo approach [docs], quotes: EE changes "required a backport"; "A small CE spec change failed the EE master pipeline, and fixing it took hours"; each release needs MRs in both repos and "EE must merge from CE"; "days of engineering time"; the merge tool may "never get it 100 percent right." Single codebase chosen because the two-repo flow "is proving to be inefficient." Downside accepted: CE gets unpopulated DB tables.
6. Licence [docs]: outside `/ee` is MIT; "All code in the `/ee` directory remains proprietary with source code available."

## 9. PostHog (`ee/` in one repo, plus automated mirrors)

1. Attachment [code]: `ee/` folder inside `PostHog/posthog` (MIT except `ee/`, with its own `ee/LICENSE`, source available). Two bot-synced mirrors: `posthog-foss` (`ee/` removed, MIT) and `posthog-private`.
2. Direction [code]: public repo is the source of truth; private repo is a 1:1 mirror of public `master` and tags, pushed by a GitHub App on each push and every 15 minutes by cron. `private-sync.yml` never force-pushes, and refuses to overwrite if private master has commits public lacks. A repo variable `PRIVATE_SYNC_PAUSED` pauses it "during a coordinated change that must land on private first". https://github.com/PostHog/posthog/blob/master/.github/workflows/private-sync.yml
3. Cross-side change [code]: private-only work lands on `posthog-private`; the mirror is fast-forward only, so private commits sit on top of public master. How they rebase or merge private commits: not visible [inferred: fast-forward push with the ancestor check implies private keeps public history and adds commits].
4. CI: `foss-sync.yml` stages to a branch, rewrites LICENSE to pure MIT, deletes `ee/` and workflows, commits a signed commit, then repoints `master`, so FOSS master never exposes raw `ee/`. https://github.com/PostHog/posthog/blob/master/.github/workflows/foss-sync.yml Whether the FOSS tree is tested: not checked.
5. Changed approach: not studied.
6. Licence: MIT plus `ee/LICENSE`; boundary is the directory and the strip job.

## 10. Supabase

1. Attachment [code/inferred]: one public Apache-2.0 monorepo (`apps/studio` etc.). The hosted platform is switched by an env flag `IS_PLATFORM` in Studio (`apps/studio/proxy.ts` imports it from `@/lib/constants`). Private hosted-platform backend code is not in the repo; no submodule or `.gitmodules` found (the `.gitmodules` API call returned 404).
2. Other points (cross-side change, CI, history): could not determine. Marked unchecked.

## 11. Other examples worth knowing

- Bitwarden `bitwarden/clients` [code]: closed-licence code lives in `/bitwarden_license/` in the same repo (GPL-3 default, "Bitwarden License v1.0" there only; `LICENSE.txt`). `tsconfig.base.json` maps `@bitwarden/bit-pam` etc. to `./bitwarden_license/...`. https://github.com/bitwarden/clients
- n8n [code]: files with `.ee.` in name or `.ee` in dirname are under a different licence (`LICENSE.md`). Boundary is a filename convention.
- Odoo: private `enterprise` addons repo added to the addons path is my recollection; I could not read the docs page body, so unverified.

---

## Comparison table

| Project | Attachment | Which side holds which | Dependency direction | Pin / bump | Public CI tests the pair? | Boundary |
|---|---|---|---|---|---|---|
| Tailscale-Android | Go module dep | public engine; public Android UI | UI repo to engine | pseudo-version in go.mod, human PR | engine only, in UI repo | repo split |
| Tailscale closed GUIs | other repo [inferred] | closed wrappers | closed to open | unknown | unknown | repo split |
| VS Code | build overlay + `product.json` | open core; closed product build | closed contains open | n/a | unknown | config overlay, licence |
| Chromium/Chrome | gclient nested checkout | public root; private `src/internal` | private nested in public root | `src_internal_revision` in public DEPS | n/a (private) | `DEPS` condition |
| Sentry | sibling checkout, separate repos | public `sentry`; private `getsentry` | private imports public | SHA, bot bumps on each public merge | yes: dispatch to private per PR | repo split |
| Grafana | sibling checkout + build tags + file overlay | OSS base; enterprise repo | enterprise overlays OSS | sync workflow (direction unread) | OSS only publicly | build tags |
| Mattermost | sibling checkout + go.work + tag | public interfaces; private impls | private implements public interfaces | peer HEAD hash recorded | Team test set; EE private | build tags, dir |
| Cal.com old | private git submodules in public repo | public monorepo; private apps | public pointed at private | submodule SHA | no | `.gitmodules` removal |
| Cal.com now | two repos, separate branch sync | private product; public Cal.diy | none (diff sync) | cherry-picks | separate | repo split |
| GitLab | `ee/` in one repo + FOSS mirror | one tree | EE inside | none needed | yes: as-if-foss | directory |
| PostHog | `ee/` in one repo + 2 mirrors | one tree | public to private fast-forward | mirror every push + cron | n/a | directory + strip job |
| Bitwarden / n8n | folder / filename in one repo | one tree | n/a | none | one CI | folder / filename |

## What failed and why

1. GitLab, two repos CE and EE (merged into one in 2019). Cause: every release and many changes needed merges in both repos; "A small CE spec change failed the EE master pipeline, and fixing it took hours"; "days of engineering time"; merge automation could "never get it 100 percent right." [docs] https://about.gitlab.com/blog/merging-ce-and-ee-codebases/ Relevance: this is the risk for our 10% two-sided commits if public and private histories drift. Their fix keeps one tree and strips at export.
2. Cal.com private submodules in the public repo (2022 to 2023). Cause per the removal PR: the public clone auto-initialized submodules; `yarn.lock` differed for "free, enterprise and core team members"; custom deploy scripts were needed on Vercel. [code] https://github.com/calcom/cal.com/pull/6585 Their replacement was an opt-in script. Relevance: a submodule that points from public to private is the wrong direction for us; ours points private to public, which does not have these problems. The lockfile split remains a risk for us because `arden-app` will list `engine/*` as workspaces (one lockfile in the private repo, none authoritative in public; check this).
3. Cal.com later (2026-04): full split with a long-lived synced branch, cherry-picked security fixes, separate secrets. Reaction was critical [docs, secondary]. Relevance: syncing two diverged histories by diff and cherry-pick is manual and error-prone.
4. VS Code Copilot Chat: a separate public repo was folded back into the main repo and archived (2025 to 2026-05). Cause not stated; the blog says the goal was integration into core. [code/docs] Relevance: a split along a boundary that both sides keep editing becomes a merge back.
5. Mattermost: an older import mechanism was deleted ("Clean up the old means of importing enterprise source", [code]); reason not stated.
6. Grafana is mid-refactor to a shared wire graph so Enterprise reuses OSS providers; the OSS/enterprise overlay file approach needed generated import files and a sync tool [code]. Reason not stated.

## Takeaways relevant to Arden

- Pin by exact SHA, bump by bot on every public merge (Sentry). A submodule gives this for free; add the bot: a workflow in `arden` that opens or pushes the `engine/` pointer bump in `arden-app`, with a retry loop like Sentry's.
- Test the private side against each public PR before merge, not after (Sentry dispatch, GitLab as-if-foss in reverse). Our direction is public to private, so the failure mode is: a public change merges, then private breaks. A dispatch from public PRs to a private check job catches it.
- Keep the 10% two-sided changes as two commits with a fixed order: public first, merge, bump pointer, then private commit. PostHog's `PRIVATE_SYNC_PAUSED` flag and the Tailscale-Android bump commits are the nearest examples of this order. I found no project doing atomic two-repo commits.
- Public side must never name private code. Where private code needs to plug in, use interfaces plus registration in the public side (Mattermost `einterfaces`, Sentry settings hooks, Grafana `IsEnterprise=false` stub). Copy only if needed.
- Keep the public repo buildable and tested alone (Chromium default `checkout_src_internal False`; Mattermost Team tests; GitLab as-if-foss).

## Could not check

- Any private repo (`getsentry/getsentry`, `grafana-enterprise`, `mattermost/enterprise`, Chrome `src-internal`, VS Code's product build repo, Tailscale's closed GUIs and control server, Supabase platform).
- Cal.com handbook page (login redirect); reasons for the 2023 removal beyond the PR body.
- Whether Chromium/Tailscale/Grafana have bump bots (not searched beyond the files above).
- Grafana sync direction (the `sync-mirror-event.yml` file does not say), enterprise CI.
- Odoo (page body unread), Supabase beyond the repo tree, GitLab merge-train internals, Sentry developer docs for running getsentry.
- Dates for Mattermost's import change.
- `gh search code` results are partial; absence in one result is not proof of absence.
