# Vault step 2: Keys

Date: 2026-11-17. App branch `tim/vault` (this worktree). Engine branch `tim/vault` in the worktree `../engine-vault`, from engine `origin/main` `eeaa694`. Draft: Paper file "Arden — Vault" (light artboards 8N-0, C3-0, GR-0, XM-0, YE-0, 1IO-0, 1J0-0, 1KC-0, 1KR-0 compared).

The owner's words: "why do you think we build VAULT???"; keys work "as something from .env"; "why only one?" (several addresses); "who using FOOBAR_API_KEY for websites" (plain names).

## How it works

1. The user saves a key in Settings → Vault → Keys: a plain name ("Todoist"), the key, and "Send only to" (one or more hosts, or a local address with a port such as `localhost:11434`). It is stored in the main process's encrypted vault beside the saved passwords, in a document the engine's broker refuses to read or write.
2. The agent calls `vault_list` (names, variables, addresses, user names; never values), then `vault_use_key` with a reason. The card "Use your Todoist key?" says where Arden sends it; Allow once allows it for this run, Always allow saves a `vault_key` rule in this Space only, Deny refuses. A key that is missing is asked for with `vault_ask_key`: the "Add a Todoist key" card with a masked field; the renderer saves it through its own bridge, and the run may use it at once.
3. Every later `exec_command` of the run (access network or host) gets `TODOIST_API_KEY` holding a fake value, plus `HTTPS_PROXY`/`HTTP_PROXY` (and lower case), `NO_PROXY=""`, `NODE_USE_ENV_PROXY=1` and the certificate variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, `GIT_SSL_CAINFO`). The engine asks the app for these over the broker (`key_environment`) and never receives a value.
4. The key proxy in the Electron main process opens (with its own certificate authority, made in memory at launch) only connections to an address on one of the run's keys, swaps the fake for the real key in request headers, and swaps the real key back to the fake in the response's headers and body. Everything else is passed through untouched, so it carries only the fake. It refuses rather than sends when it cannot swap safely.
5. Before the agent reads any command output (`exec_command`, `write_stdin`, the saved full-output artifact), the engine asks the app where saved keys and passwords appear in it (`find_secrets`, ranges only) and replaces them with "[saved secret]". If that check fails, the output is withheld.

## What changed

### Engine (`../engine-vault`, branch `tim/vault`)

- `libs/std/src/vault-key.ts` (new, export `@arden-hq/std/vault-key`): the one implementation of a key's rules, used by the server, the Vault page and the main process: name (`keyName`), variable (`variableOf`: "Todoist" → `TODOIST_API_KEY`, a name ending in KEY or TOKEN keeps it), "Send only to" parsing (`readAddresses`, `storedAddresses`) and which request an address covers (`addressCovers`: exact host; no port means https on 443, or http on 80 for this machine; plain http to another machine never). Tests: `libs/std/test/vault-key.test.ts`.
- `apps/server-ts/src/credentials/vault-keys.ts` (new): the `VaultKeyBroker` interface (list, key environment, find secrets), strict decoders (a list or environment with any extra field is refused), the `VaultKeys` service (per-run grants, the environment, the windowed output scrub, the ask limit of 5 per 5 minutes per chat counted once per call), `keyVariables`, `looksLikeSecret`.
- `apps/server-ts/src/daemon-credential-vault.ts`, `daemon.ts`, `config/options.ts`, `http/server.ts`: the broker's three new operations, passed to tools as the `VaultKeys` layer.
- `apps/server-ts/src/tools/vault.ts` (new): `vault_list`, `vault_use_key` (card `vault_key_use`), `vault_ask_key` (card `vault_key_ask`, refused unattended); `browser_ask_secret` is registered through this group so it shares the ask limit. Registered in `registry.ts`, grouped as `vault` in `tool-catalog.ts`, summaries and verbs added.
- `apps/server-ts/src/tools/exec-command.ts`, `shell-policy.ts`: `ShellRuntime.keyProxy` (stand-ins and port); the variables go last, after the user's own proxy and certificate variables; the macOS network sandbox allows exactly the proxy's port on localhost; a sandboxed command without network gets no keys; a run allowed a key whose environment cannot be prepared does not run the command; output is scrubbed as above. (The brief named `ShellRuntimeOptions.environment`; that hook replaces the whole inherited environment and the shell keeps only an allowed list from it, so a dedicated `keyProxy` field was added instead.)
- `apps/server-ts/src/tools/browser-ask-secret.ts`: returns the saved user name to the agent; its card button says "Save password"; refuses a purpose that looks like a secret; counts toward the ask limit.
- Rules: `persistence/permissions/rules.ts` subject `{ kind: "vault_key", name }`; migration `0170_vault_key_rules` rebuilds `permission_rules` with `key_name` and the new subject kind (rules and their history triggers kept; schema section `capabilities.ts` declares the same); `persistence/sqlite/permission-rules.ts` stores it; `persistence/sqlite/permissions.ts` makes a `vault_use_key` card's Always allow save that subject in the run's own list only; `tool-approval-resolve.ts` refuses a global grant for it; `execution/rules.ts` `matchesVaultKey`; `http/permissions/rule-items.ts`, `permission-offer.ts` name it ("Use the Todoist key").
- Protocol: `tools/display.ts` card facts `vault_key_use`, `vault_key_ask`; `chat/approval-presentation.ts` field labels `key`, `sendTo`, `reason`; `permissions/contracts.ts`, `schema.ts` the `vault_key` rule subject; `views/tool-words.ts`.
- `prompts/authored/chat/base.md`: one rule (never ask for or print a secret; use the Vault tools by name).
- Tests: `test/vault-keys.test.ts` (10: the engine refuses a list or environment that carries a value; grants per run; the scrub across a window edge and its failure; the ask limit; key-use decisions; the card's rule subject; secret-shaped reasons; the stand-ins replace the user's proxy variables; the macOS network sandbox reaches the proxy's port and no other local port), `test/migration-vault-key-rules.test.ts`, migration pin 170.

### App (this repo)

- `electron/vault-keys.cjs` (new): the key store (document `vault-keys`, 64 keys, value 8 to 8,192 printable characters without spaces, 1 to 16 addresses, unique by variable; adding never replaces; editing without a value keeps it). `list` returns name, variable, addresses, saved time.
- `electron/credential-vault-broker.cjs`: `vault-keys` joins `site-secrets` as a host-only document (read, write and clear refused); new operations `list_vault`, `key_environment`, `find_secrets`, refused when the vault has no Vault host.
- `electron/vault-host.cjs` (new): the store, the proxy, the IPC (`vault:listKeys`, `vault:saveKey`, `vault:deleteKey`, main window only) and the three broker operations. `main.cjs` creates one site-secrets store shared by the browser and the Vault, and closes the proxy on quit.
- `electron/vault-key-proxy.cjs`, `electron/vault-key-certs.cjs` (new): the proxy and its certificate authority (ECDSA P-256, DER written by hand, no new dependency; certificates verified by Node, curl, LibreSSL `-x509_strict` and Python's default context). Proxy rules: a token per run and reach in the proxy URL (no token: 407); fakes random per position with the key's length, letter case, digits and separators, never the key; a fake in the URL for a listed host is refused; a deleted key's fake is refused anywhere; a changed key length is refused; a vault read failure is refused; a sandboxed command's session reaches no local service except an address on its key (DNS answers checked too).
- `electron/browser-secret-fill.cjs`, `browser-tool-host.cjs`: the `site_secrets` answer carries the user names.
- Renderer: `features/settings/components/VaultTab.tsx` Keys section (key rows, model servers with a key from `/model-endpoints` as "Model server. Only Arden uses it." opening Settings → Models, Add a key; loading, empty, could-not-read), `vault/KeyDialogs.tsx` (add, edit, delete confirm, save failed, address refused, name taken), `lib/vaultKeys.ts`; `features/chat/components/VaultKeyCards.tsx` (`KeyUseCard`, `KeyAskCard`), `domain/approval/vaultKeyApproval.ts`, wired in `ApprovalBanner.tsx` and `approvalDecision.ts`; `domain/vault/vaultWords.ts` holds the one "Arden could not save it. Try again."; the rule's icon and sentence in Permissions.
- Tests: `tests/vaultKeys.test.ts` (6), `tests/vaultKeyProxy.test.ts` (5), `tests/electronVendor.ts` (the main-process std bundle mapped to source for tests).
- `docs/vault/key-e2e.mjs`: the end-to-end check.

## Acceptance checklist

| # | Requirement | Result |
|---|---|---|
| 1 | Key record (name, value, addresses, savedAt) beside saved passwords, same encryption | pass: `vault-keys.cjs`, tests "key store" |
| 2 | The engine cannot read a key value by any broker call | pass: `vaultKeys.test.ts` "cannot read, write or clear the keys or passwords as documents", "no Vault operation answers with a key's value or a password"; engine side refuses extra fields (`vault-keys.test.ts`) |
| 3 | Safe list; model-server keys listed, not offered to the agent | pass: list tests; shot k01 (OpenRouter row); `vault_list` has keys and passwords only |
| 4 | Keys section, add / edit / delete dialogs, all states, light and dark | pass: shots k01–k08 |
| 5 | Plain names, unique; variable derived and told to the agent | pass: std tests; shot k06e; e2e `vault_list` result |
| 6 | Several addresses, local allowed | pass: std tests; e2e used `localhost:<port>` |
| 7 | Proxy with its own CA; listed host gets the real key | pass: proxy tests (http and https); e2e |
| 8 | Unlisted host gets only the fake | pass: proxy test; e2e |
| 9 | Fails closed when it cannot swap | pass: proxy test "refuses what it cannot swap safely" (URL, vault read failure, deleted key, no token); engine refuses a command whose keys cannot be prepared |
| 10 | Fakes random, shaped like the key, never derived | pass: proxy test "fake values" (shape only; two fakes for the same key differ) |
| 11 | Shell gets fakes, proxy and certificate variables; sandbox allows the proxy port | pass: `vault-keys.test.ts` (variables; real macOS sandbox run) |
| 12 | Agent tools: list, ask for a missing key; cards "use a key" and "key is missing" with saving and save failed | pass: tools registered (startup test); shots c01–c04 |
| 13 | Rule subject "this key in this Space" | pass: migration test, card subject test; Always allow offered for the Space only |
| 14 | Scrub key values from shell output | pass: engine scrub test; e2e "the file with the real value was scrubbed" |
| 15 | Base prompt rule; refuse secret-like reasons; 5 asks per 5 minutes | pass: base.md; `vault-keys.test.ts` |
| 16 | `browser_ask_secret` returns the user name; "Save password" | done in code; not covered by a test of its own (the browser broker is not stubbed in the engine tests) |
| 17 | Real end-to-end with a throwaway profile and local stand-ins | pass: 11/11, see below |

## End-to-end check

`bun run dev --ephemeral --remote-debugging-port=9334` (from `apps/desktop`, stopped afterwards), then `node docs/vault/key-e2e.mjs 9334 .local/demos/vault/e2e`. A scripted local model server stands in for the model; two local echo servers stand in for the service. The run saved the test key through the app's Vault bridge, added the model server, opened a chat, answered the "Use your Todoist key?" card and the command card as their buttons do (`POST /tools/result`), and checked:

```
PASS the test key is saved through the Vault bridge: saved
PASS the renderer's list has no value
PASS the run finished
PASS a card asked to use the key: vault_use_key, exec_command
PASS the listed server got the real test value: ["Bearer tdk_e2eTEST1794889644773abcdefXYZ"]
PASS the other server got only a fake of the same shape: ["Bearer qmy_y6mBVPP0022795077656xrwyjjXSS"]
PASS the transcript never holds the real value
PASS nothing sent to the model holds the real value
PASS the command printed the fake variable
PASS the listed server's echo came back as the fake
PASS the file with the real value was scrubbed
11/11 passed
```

## Blast radius

- `permission_rules` table (migration 170, rebuild): every rule list and the rule history triggers. Kept rows and triggers are checked by `migration-vault-key-rules.test.ts` and the schema tests; the full server suite passed (1208 tests).
- `RuleSubject` / `PermissionRuleSubject`: Settings → Permissions rows (icon, sentence), permission offers' wording, rule matching (`matchesTool` ignores the new kind). Not shown in a screenshot.
- `ShellRuntime` and the sandbox profile: every command. Without a granted key nothing changes (`keyProxy` undefined); the agent-bash-sandbox suite passed.
- Command output: every `exec_command` / `write_stdin` result now goes through one broker round trip (64K-character windows) when the app is there; without the app it is unchanged.
- `browser_ask_secret`: now registered in the `vault` group; its card's approve label changed to "Save password"; it now counts toward the ask limit.
- Credential broker: two documents are host-only; the three new operations need the Vault host.
- Site secrets: one store instance now shared by the browser and the Vault (was one per browser).
- Approval UI: `ApprovalBanner` draws the two new cards; the approve chord is blocked on the ask card, like the password card.
- Owner decisions followed: VAULT_RESEARCH "Decisions" (plain names, several addresses, the agent never sees a key, model-server keys listed and not offered, Always allow is this key in this Space, "Not now" on asks).

## Commands run

App (each part of `just check` run separately; the first is the expected failure):

```
node tooling/engine-source.mjs check      # fails: the engine in use is the local branch, not the pin (expected until the engine lands)
node tooling/main-process-deps.mjs        # ok
bun run check:recipes                     # ok
bun run --cwd apps/desktop typecheck      # ok
bun run --cwd apps/desktop test           # 77 pass, 0 fail
bun run --cwd landing typecheck           # not run this round (no landing change)
bun run css:tokens / css:rows / check:ios / css:spin / css:loops / css:layers   # ok
bun run --cwd apps/desktop check:compiler # ok
bun run lint / format:check / knip / depcruise   # ok
tsc -p apps/desktop/electron/tsconfig.json       # ok
```

Engine: `typecheck:libs`, `typecheck:server`, `typecheck:cli`, `check:tells`, `check:decision-words`, `check:recipes`, `lint`, `format:check`, `knip`, `depcruise`, `test:libs`, `test:server` (195 files, 1208 tests, 0 failed), `startup-without-credential.test.ts` (1 passed). `test:cli`, `test:dist`, the relay tests and `just speed` were not run.

Screenshots: `.local/demos/vault/shots-step2/` (39 files, light and dark): k01 keys, k02 row hover, k03 empty, k04 loading, k05 could not read, k06 add, k06b key shown, k06c save failed, k06d address refused, k06e name taken, k06f after add, k07 edit, k07b after edit (light), k08 delete confirm, c01 use-a-key card, c02 ask card, c02b typed, c02c shown, c03 saving, c04 save failed. Rig: `.local/demos/vault/` (`main.tsx`, `capture-step2.mjs`, `daemonStub.ts`): the real components on the demo daemon, with in-memory key and password stores.

## Not done, and why

- The engine commits are only on the local branch `tim/vault`; nothing was pushed or pinned (as asked). Until they land on the engine's GitHub `main` and `just engine pin` runs, `just check` fails on its first step.
- The live output a running command streams to the owner's chat is not scrubbed; everything the agent reads (the result, `write_stdin`, the saved output artifact) is. The response swap in the proxy keeps the key out of the command in the first place.
- The proxy swaps keys in request headers only. A fake in the URL of a listed host is refused; a fake in a request body goes out as the fake.
- A helper agent's run has its own run id, so it calls `vault_use_key` itself (a saved Always allow answers it without a card).
- A sandboxed command without network gets no keys. A user's own upstream proxy is not chained while keys are active.
- The certificate authority is new at each app launch: a command left running across a restart loses its proxy.
- On Linux the "no local services" limit for sandboxed commands is held by the proxy only; bubblewrap shares the host's network.
- The cards were captured in the rig and answered by request in the end-to-end run, not clicked in the live app.
- `browser_ask_secret`'s user name and button word have no test of their own.
- The development ledger is in this worktree's `.local/ledgers/vault-step-2-keys`: writing into the main checkout's `.local` was refused by the tool's safety check.
- The independent reviewer: the lead runs it.
