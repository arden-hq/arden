# Vault step 2: Keys

Date: 2026-11-17. App branch `tim/vault` (this worktree). Engine branch `tim/vault` in the worktree `../engine-vault`, from engine `origin/main` `eeaa694`. Draft: Paper file "Arden — Vault" (light artboards 8N-0, C3-0, GR-0, XM-0, YE-0, 1IO-0, 1J0-0, 1KC-0, 1KR-0 compared).

The owner's words: "why do you think we build VAULT???"; keys work "as something from .env"; "why only one?" (several addresses); "who using FOOBAR_API_KEY for websites" (plain names).

## How it works

1. The user saves a key in Settings → Vault → Keys: a plain name ("Todoist"), the key, and "Send only to" (one or more hosts, or a local address with a port such as `localhost:11434`). It is stored in the main process's encrypted vault beside the saved passwords, in a document the engine's broker refuses to read or write.
2. The agent calls `vault_list` (names, variables, addresses, user names; never values), then `vault_use_key` with a reason. The card "Use your Todoist key?" says where Arden sends it; Allow once allows it for this run, Always allow saves a `vault_key` rule for this key (by its id) in this Space only, Deny refuses. No approval mode allows a key by itself: without the owner's answer or such a rule, the card asks, and waits in the chat when nobody is there. A key that is missing is asked for with `vault_ask_key`: the "Add a Todoist key" card with a masked field and an editable "Send only to" field holding the agent's suggestion; only what the owner leaves there is saved, saving allows the key for this run only, and no rule is created.
3. Every later `exec_command` of the run (access network or host) gets `TODOIST_API_KEY` holding a fake value, plus `HTTPS_PROXY`/`HTTP_PROXY` (and lower case), `NO_PROXY=""`, `NODE_USE_ENV_PROXY=1` and the certificate variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, `GIT_SSL_CAINFO`). The engine asks the app for these over the broker (`key_environment`) and never receives a value.
4. The key proxy in the Electron main process opens (with its own certificate authority, made in memory at launch) only connections to an address on one of the run's keys and swaps the fake for the real key in request headers. Everything else is passed through untouched, so it carries only the fake. It refuses rather than sends when it cannot swap safely. **The security boundary: the real key is only ever sent to the addresses the owner listed.** The proxy also swaps the real key back to the fake in a listed address's answer and refuses answers it cannot read (compressed, a transfer coding other than chunked, a partial answer), but that is a best-effort last guard, not a promise: a listed service that hands the key back to its caller in an encoded form (base64, a JSON escape) would reveal it. This weak point is recorded in `VAULT_RESEARCH.md`. One more risk is accepted there (third review): A key whose address is on this Mac (for example `localhost:11434`) goes to whatever program is listening on that address. A command the owner allowed to run with host access could start its own listener there while the real service is not running, and receive the key. A sandboxed command cannot: the sandbox refuses to bind a port. The key cards already say "Any program on this Mac that listens on localhost:11434 can receive it."
5. Every tool result of a run's toolset (its text, preview, text blocks, and a failure's message) passes through one scrub before the model reads it (`createToolset`'s `scrub`, set in the registry from `vaultResultScrub`): the engine asks the app where saved keys of 8 or more characters appear (`find_secrets`, ranges only; never saved site passwords, so printed guesses cannot test a password) and replaces them with "[saved secret]". If that check fails, the text is withheld. Like the answer swap, this is a last guard, not the boundary.
6. When a run ends (done, failed or stopped; not when it pauses for a card), the engine forgets its grants and tells the app (`end_key_session`): the run's proxy token and fakes stop working, and its open connections through the proxy are closed. Every request on a kept-alive connection checks that its session is still live. The proxy also ends a session after an hour unused or six hours in all.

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
PASS the renderer's list has no value: [{"id":"4e11c80c040738a5368cb42e","name":"Todoist","variable":"TODOIST_API_KEY","addresses":["localhost:60533","localhost:60534"],"savedAt":"2026-11-17T05:28:10.219Z"}]
PASS the run finished
PASS a card asked to use the key: vault_use_key, exec_command
PASS the listed server got the real test value: ["Bearer tdk_e2eTEST1794893290174abcdefXYZ"]
PASS the other server got only a fake of the same shape: ["Bearer qfg_y6dAKJT6011234109269jzucyrOCN"]
PASS the transcript never holds the real value
PASS nothing sent to the model holds the real value
PASS the command printed the fake variable
PASS the listed server's echo came back as the fake
PASS the file with the real value was scrubbed
PASS a listed server answering gzip is refused, and was asked for identity with its own Host: [{"host":"localhost:60534","encoding":"identity"}]
PASS a finished run's proxy token is refused: status 407
PASS in Never ask with no rule, the key's card still asks: Use your Todoist key?
14/14 passed; output in .local/demos/vault/e2e
```

Second round (after the security review, on engine 2c39899; the later engine commit only changes a tool description) adds three checks: a listed server that answers gzip (refused; it was asked for identity with its own Host), the finished run's proxy token (407), and a key asked for in Never ask with no rule (the card asks).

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
bun run --cwd apps/desktop test           # 80 pass, 0 fail (second round)
bun run --cwd landing typecheck           # ok
bun run css:tokens / css:rows / check:ios / css:spin / css:loops / css:layers   # ok
bun run --cwd apps/desktop check:compiler # ok
bun run lint / format:check / knip / depcruise   # ok
tsc -p apps/desktop/electron/tsconfig.json       # ok
```

Engine (second round): `typecheck:libs`, `typecheck:server`, `typecheck:cli`, `check:tells`, `check:decision-words`, `lint`, `format:check`, `knip`, `depcruise`, `test:libs` (all pass; loop 129, std 29), `test:server` (third round: 1213 tests passed, 0 failed); app tests 86 pass; `key-e2e.mjs` 14/14 on engine 60a67c9, `startup-without-credential.test.ts` (1 passed). `test:cli`, `test:dist`, the relay tests and `just speed` were not run.

Screenshots: `.local/demos/vault/shots-step2/` (51 files, light and dark, re-shot after the review fixes and the card-edge rule; added c05 use card with a local address, c06 ask card with a local address, c06b address refused, c07 name taken, c08 password card, c09 automation card): k01 keys, k02 row hover, k03 empty, k04 loading, k05 could not read, k06 add, k06b key shown, k06c save failed, k06d address refused, k06e name taken, k06f after add, k07 edit, k07b after edit (light), k08 delete confirm, c01 use-a-key card, c02 ask card, c02b typed, c02c shown, c03 saving, c04 save failed. Rig: `.local/demos/vault/` (`main.tsx`, `capture-step2.mjs`, `daemonStub.ts`): the real components on the demo daemon, with in-memory key and password stores.

## Security review fixes (second round)

The independent security review found the first version not safe to merge. Each item, as fixed:

1. **The agent picked "Send only to".** The "Add a … key" card now has an editable "Send only to" field, pre-filled with the agent's suggestion and read with the same rules as the Vault dialog; only what the owner leaves there is saved. Its sentence is "Arden sends it only to the addresses below and never shows it to the agent." Saving allows the key for this run only; the ask tool creates no rule (shots c02, c06, c06b).
2. **Key leak through a compressed answer; Host and absolute-form forwarded.** On a request to a listed address the proxy asks for `accept-encoding: identity` and refuses any answer whose content-encoding is not identity (the reviewer's `gzip.cjs` is now the test "refuses a compressed answer from a listed host"); it sets `Host` from the checked target, sends the path in origin form only, and swaps the real value back to the fake in the answer's headers and body for every key the host covers, sent or not (tests in `vaultKeyProxy.test.ts`; end to end, the gzip server got `accept-encoding: identity` and `Host: localhost:<port>`, and the command got the refusal).
3. **Never ask used a key without a card.** `vault_use_key` no longer bypasses its own requirement: a key needs the owner's answer on its card (checked against the key's id) or a saved rule for this key in this Space, in every mode; the helper reviewer cannot answer it (owner-only card). Test `vault-keys.test.ts` "needs the owner's card or a rule for this key, in every mode"; end to end, a Never ask chat with no rule got the card.
4. **Allow once outlived the run.** New broker operation `end_key_session`, called when a run's runner ends however it ends; the proxy's idle limit is now one hour and its absolute limit six hours from the session's start, whatever the use. Tests: "refuses a finished run's token, and any token past its lifetime" (app), "ends the run's proxy session when its runner ends" (engine); end to end, the finished run's token got 407 and nothing reached the server.
5. **The scrub.** (a) One owner: the loop's `createToolset` takes a `scrub` that runs over every result's content, preview, text blocks and failure message; the server's registry sets it from the Vault, and the per-tool scrub in `exec_command`/`write_stdin` is gone (test `libs/loop/test/result-scrub.test.ts`). (b) The engine's scrub skips values under 8 characters (test: a 4-digit PIN gives no ranges); the browser's own scrub of a password it typed is unchanged. (c) One search: `secretRanges` in `site-secrets.cjs` serves both `redactSecrets` and `find_secrets`.
6. **Local addresses.** (a) Both key cards add "Any program on this Mac that listens on localhost:11434 can receive it." when an address is on this Mac (`onThisMachine` in `@arden-hq/std/vault-key`; shots c05, c06). (b) The proxy resolves a name once and connects to the address it checked (tunnel and request), so a second lookup cannot point it elsewhere. This path has no test of its own: it needs a non-local address.
7. **Smaller.** A taken name on the ask card shows "A key named Todoist already exists." and keeps the card open (shot c07). A key gets a random id when added and keeps it while edited; the `vault_key` rule matches the id (migration 170 has `key_id`), so deleting a key and adding a new one with the same name does not carry an old Always allow over (tests on both sides). `browser_ask_secret`'s "Save password" and the user name it returns have tests.
8. **Can one run read another run's token or fakes?** Checked on this Mac (Darwin 27.2): a process started with `ARDEN_PROBE_TOKEN=probe123` in its environment, read by another process of the same user, shows no environment through `ps -E`, `ps eww`, or `sysctl KERN_PROCARGS2` (the probe printed `False`). So a host or sandboxed command (the sandbox runs `/bin/ps` outside itself) cannot read another command's environment this way. What remains: a command could still attach a debugger to another same-user process if macOS lets it (Developer Tools access), and on Linux `/proc/<pid>/environ` is readable by the same user. Not fixable here without binding the proxy to the calling process (no portable way to get a TCP peer's process in Node); the limits are that a token ends with its run and only ever sends a key to the key's own addresses.

### Card edges (owner, item 9)

The owner's rule, after his correction: text has one inset on both sides (the card's content inset); a boxed field hangs out by its own text inset on both sides; the buttons end on the card's box edge (the field's box edge when the card has a field, the text edge when it has none); and the last button is as far from the bottom edge as from the end edge. One implementation in `components/layout/card-layout.css`: the card publishes `--approval-field-hang-sm` (since the third round the only box inset; the default-size one is gone), a card with a hung field publishes `--approval-box-inset` (the automation frame always, a card holding `.approval-secret-field` through one `:has()` on that field), and the shared action row reads it for its end and bottom padding, with the content inset as the fallback. Deleted: `--automation-body-inset`, the per-field calc on `.approval-secret-field`, the document's own bottom padding, and the end-only title padding. Found on the way: the automation sections' grid gap (12px) also applied between its columns, so its text started 12px off the text line; `column-gap: 0` fixes it. The mail document's `--mail-body-hang` hangs typed text inside its own well, a different pattern, and was left as it is apart from the shared bottom padding; RedirectCard holds no field. Measured with `docs/vault/card-edges.mjs` on the rig after the third round (x in CSS pixels; an undocked card spans 320 to 880, a docked one 0 to 1200 in the rig):

| Card | Theme | Title / sentence / typed / error / fact label / row label start x | Box from card left | Box from card right | Field box end x | Last button end x | Text inset (no field) | Last button to card end | Buttons to card bottom | Result |
|---|---|---|---|---|---|---|---|---|---|---|
| password card | light | 336 / 336 / 336 / 336 / 336 / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| use a key | light | 336 / 336 / – / – / – / – | – | – | – | 864 | 16 | 16 | 16 | pass |
| use a local key | light | 336 / 336 / – / – / – / – | – | – | – | 864 | 16 | 16 | 16 | pass |
| add a key | light | 336 / 336 / 336 / 336 / 336 / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| add a local key | light | 336 / 336 / 336 / 336 / – / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| automation | light | 336 / 336 / 336 / 336 / – / 336 / 336 | 8 / 7 | 8 / 7 | 873 | 873 | – | 7 | 7 | pass |
| use a key, docked | light | 16 / 16 / – / – / – / – | – | – | – | 1184 | 16 | 16 | 16 | pass |
| add a key, docked | light | 16 / 16 / 16 / 16 / – / – / – | 7 / 7 | 7 / 7 | 1193 / 1193 | 1193 | – | 7 | 7 | pass |
| automation, docked | light | 16 / 16 / 16 / 16 / – / 16 / 16 | 8 / 7 | 8 / 7 | 1193 | 1193 | – | 7 | 7 | pass |
| password card | dark | 336 / 336 / 336 / 336 / 336 / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| use a key | dark | 336 / 336 / – / – / – / – | – | – | – | 864 | 16 | 16 | 16 | pass |
| use a local key | dark | 336 / 336 / – / – / – / – | – | – | – | 864 | 16 | 16 | 16 | pass |
| add a key | dark | 336 / 336 / 336 / 336 / 336 / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| add a local key | dark | 336 / 336 / 336 / 336 / – / – / – | 7 / 7 | 7 / 7 | 873 / 873 | 873 | – | 7 | 7 | pass |
| automation | dark | 336 / 336 / 336 / 336 / – / 336 / 336 | 8 / 7 | 8 / 7 | 873 | 873 | – | 7 | 7 | pass |
| use a key, docked | dark | 16 / 16 / – / – / – / – | – | – | – | 1184 | 16 | 16 | 16 | pass |
| add a key, docked | dark | 16 / 16 / 16 / 16 / – / – / – | 7 / 7 | 7 / 7 | 1193 / 1193 | 1193 | – | 7 | 7 | pass |
| automation, docked | dark | 16 / 16 / 16 / 16 / – / 16 / 16 | 8 / 7 | 8 / 7 | 1193 | 1193 | – | 7 | 7 | pass |

## Third round

### Card edges, again (lead, A to C)

- **A. One box inset for every approval card.** Every field in an approval card now takes the small field padding: `foundation.css` sets `--field-pad-inline` to the small value for fields inside `.approval-card`, `.approval-frame` and `.site-secret-card` (field metrics stay in foundation, as the `css:tokens` guard asks). The automation frame's details, its grid columns (`--automation-field-interior`) and its disclosure row all derive from the small padding, so its box inset is 7px like the key cards'. `--approval-field-hang` (the default-size one) is deleted. Shot c09: the buttons sit 7px in from the end and the bottom, clear of the corner.
- **B. The dock.** Measured before: the dock's bottom was its own number (`--ask-dock-foot-bottom`: 14px, 12px for a mail document) while the end gap was 7px or 16px. Now the dock card publishes the docked card's insets (`--approval-content-inset` from `--ask-dock-inset`, and the box inset through the same `:has()` as the cards) and `--ask-dock-foot-bottom` reads the box inset, so the pager and the buttons sit on one line and the two gaps are equal: 7px with a field, 16px without (rows "docked" in the table).
- **C.** The proxy's pass-through takes an `openTunnel` function; the test gives it a lookup that answers 203.0.113.10 once and checks the tunnel goes to 203.0.113.10 with one lookup.

### Second security review (items 1 to 8)

The boundary is stated in the proxy's header, in "How it works" and in `VAULT_RESEARCH.md`: the real key is only ever sent to the addresses the owner listed; the answer swap and the output scrub are last guards. The reviewer's `poc2/poc.cjs`, run against this code: the kept-alive connection reaches the service once (`upstreamSaw: ["REAL"]` for the first request only; the request after `end()` and the one after six hours never arrive), a new connection gets 407, the `Transfer-Encoding: gzip, chunked` answer becomes a 502 with nothing to unzip, and the two Range halves come back as the whole answer with the fake (`joinedContainsReal: false`). Each attack is a test in `vaultKeyProxy.test.ts`.

1. Fixed: `forward` checks on every request that the session is still the run's and in time; `end()` and expiry close the run's connections.
2. Fixed: on a request a key covers, a transfer coding other than chunked is refused; `transfer-encoding` is never copied back and `content-length` is not copied back on such a request (the proxy frames the answer).
3. Fixed: `range` and `if-range` are dropped on such a request and a 206 is refused.
4. Fixed: `find_secrets` looks for saved keys only (8 characters or more), never site passwords; tests both ways (a key is found, a password is not). The browser's own scrub of a password it typed is unchanged.
5. Fixed: `vault_ask_key` refuses more than 3 addresses or one longer than 80 characters with a clear error; the main process refuses the same from the card (`fromCard`), the renderer does not draw an ask card past the limit, and the card's "Send only to" is a text box that grows, so every address is visible (shot c10). One rule: `fitsCard` in `@arden-hq/std/vault-key`.
6. Fixed: an IPv4-mapped or IPv4-compatible IPv6 address is checked as its IPv4 address (`[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `[::ffff:0:0]`, `[::127.0.0.1]` all refused for a sandboxed command; test).
7. Fixed: grants are stored by the key's id, and forgotten when the run ends (not when it pauses: the first attempt cleared them on pause, which the end-to-end run caught; fixed and tested in `endsKeySessions`).
8. Checked in code: a helper agent's run is a chat run in an agent session, built by the same `makeBuiltInChatRunners` (`chat/runner/built-in.ts`, the `sessionType === "agent"` branch), so it goes through `endsKeySessions`. `codeMode.call` runs tools through `options.toolset()`, which is `bound` in `tools/registry.ts` (`withMiddleware(coreToolset, …)`), and `coreToolset` is the one created with `scrub`.

## Third security review (four items)

1. **Fixed (defect): keys were found by name.** A key deleted and added again under the same name (new id, new value) was sent on a run's token that was only ever allowed the old one (the reviewer's `poc3` step 1). Now the engine sends the allowed keys' ids in `key_environment` (the broker refuses names, and any id that is not 24 hex characters), the proxy keeps a run's fakes by key id and resolves by id on every request, and a missing id is refused like a deleted key ("The Todoist key is no longer saved"). Tests: app `vaultKeyProxy.test.ts` "a key deleted and added again under its name is not sent for a run allowed the old one" (the poc as a test), `vaultKeys.test.ts` "asks for a run's keys by id only, never by name"; engine `vault-keys.test.ts` "asks the desktop for a run's keys by id, never by name".
2. **Hardening: the engine's exit ends every key session.** When the engine process exits, crashed or stopped, the server supervisor calls the Vault's `endAllKeySessions` (not a broker operation), so no proxy token outlives the engine that handed it out; a restarted engine asks again. Test: "every run's key session ends when the engine process exits" (a supervisor with a stand-in engine process that dies; the run's token then gets 407; the test fails without the change).
3. **Hardening: the certificate folder.** `prepareCertificateFolder` makes the folder owner-only (0700) when it is not there, uses an existing path only when it is a real folder owned by this user (and makes it 0700), and refuses a link, a file or another user's folder; the proxy then does not start. The two certificate files are written with the shared atomic write (`writeAtomicSync`: a new file opened exclusively, renamed over the name), so a link planted there is replaced, not written through. Tests: "the certificate folder" (2).
4. **Accepted risk, written down** in "How it works" item 4 above and in `VAULT_RESEARCH.md` "Weak points that stay": a key whose address is on this Mac goes to whatever program listens there; a command allowed host access could listen there while the real service is down. Sandboxed commands cannot bind a port.

Re-run after these changes: app desktop tests 99 pass; every part of `just check` except the pin step passes; engine `vault-keys.test.ts` 19 pass, typecheck, lint, format, knip, depcruise pass; `key-e2e.mjs` 14/14 on engine `fa03c75` (output `.local/demos/vault/e2e-round4`).

## Not done, and why

- The engine commits are only on the local branch `tim/vault`; nothing was pushed or pinned (as asked). Until they land on the engine's GitHub `main` and `just engine pin` runs, `just check` fails on its first step.
- The live output a running command streams to the owner's chat is not scrubbed, and the saved full-output artifact file on disk is not either; every tool result the model reads (including a later read of that artifact) is scrubbed of saved keys. Saved site passwords and values shorter than 8 characters are not looked for by this scrub (on purpose: see the second review, item 4).
- The proxy swaps keys in request headers only. A fake in the URL of a listed host is refused; a fake in a request body goes out as the fake.
- A helper agent's run has its own run id, so it calls `vault_use_key` itself (a saved Always allow answers it without a card).
- A sandboxed command without network gets no keys. A user's own upstream proxy is not chained while keys are active.
- The certificate authority is new at each app launch: a command left running across a restart loses its proxy.
- On Linux the "no local services" limit for sandboxed commands is held by the proxy only; bubblewrap shares the host's network.
- The cards were captured in the rig and answered by request in the end-to-end run, not clicked in the live app.
- The development ledger is in this worktree's `.local/ledgers/vault-step-2-keys`: writing into the main checkout's `.local` was refused by the tool's safety check.
- The independent reviewer: the lead runs it.
