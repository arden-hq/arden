# Vault step 3: Contact details

Date: 2026-11-17. App branch `tim/vault` (this worktree). Engine branch `tim/vault` in `../engine-vault`, commits `c4606df` and `5fd7414` on top of `60a67c9`. Draft: Paper file "Arden — Vault", light artboards 8N-0 (Contact details section), 19P-0 (add), 1AM-0 (edit), 1V7-0 (save failed), 21U-0 (delete confirm).

The owner's words: "addresses, something else maybe? i want to cover all essentials"; "address is not quite in international form tho".

## How it works

1. The owner saves contact details in Settings → Vault → Contact details: Name (required), Email, Phone, Address line 1, Address line 2, City and Postal code (one row), State or region and Country (one row). They are stored in the main process's encrypted vault file, in their own document beside the passwords and keys. The engine's broker may not read or write that document.
2. The agent calls `vault_list`. Beside keys and passwords (still without values) it now gets every contact item in full, one labelled line per filled field, under the sentence "type them into forms the user asked you to fill; never send them anywhere the user did not ask". The tool description says the same. The agent types them into pages with the browser tools it already has.
3. Contact details are not secret: no approval card, no Touch ID, and the output scrub does not look for them (it looks for saved keys only).

## What changed

### Engine (`../engine-vault`)

- `libs/std/src/vault-contact.ts` (new, export `@arden-hq/std/vault-contact`): the one implementation of the rules, used by the main process store, the Vault dialog and the server. `CONTACT_FIELDS`, `CONTACT_FIELD_LABEL`, `readContact` (each field one line, trimmed, runs of spaces made one; only Name required; length limits: Name, address lines, City and State or region 128, Email 254, Phone and Postal code 32, Country 64; an email has text on both sides of one "@" and no spaces; a phone holds digits, spaces, "+", "-", "(" and ")", with at least one digit), `contactFieldIssue` (the same check for one field, so the dialog shows every refused field at once), `addressLine` ("12 Marsh Lane, Flat 2, Bristol BS1 4DJ, England, United Kingdom"). Tests: `libs/std/test/vault-contact.test.ts` (4).
- `apps/server-ts/src/credentials/vault-keys.ts`: the strict list schema takes `contacts` (each field optional except name; any other field refused). The key is optional, so a desktop without contacts still lists.
- `apps/server-ts/src/tools/vault.ts`: `vault_list` (decision: extend it rather than add a tool, because the agent already lists the Vault first and it is one broker call); its text comes from the exported `vaultListText`. `tool-summaries.ts` says it lists contact details.
- Tests: `test/vault-keys.test.ts` "contact details in vault_list" (2: the full output with the rule, a desktop without contacts, an unknown field refused).
- `base.md` unchanged: its rule names passwords, keys and tokens only ("Never ask for a password, key or token in chat, and never print or store one"), so it does not stop the agent from using contact details.

### App (this repo)

- `electron/vault-contacts.cjs` (new): the store (document `vault-contacts`, at most 64 items, id 24 hex characters made when added and kept while edited, `savedAt` set on each save; a save gives every field, so a blank one is removed; a stored item not in its read form makes the document unreadable).
- `electron/credential-vault-broker.cjs`: `vault-contacts` is a host-only document. `electron/vault-host.cjs`: the store, `list_vault` adds `contacts` (fields only, no id or time), IPC `vault:listContacts`, `vault:saveContact`, `vault:deleteContact` (main window only). `ipc-contract.cjs`, `ipc-contract-types.d.cts`, `global.d.ts` (`SavedVaultContact`).
- `scripts/build-electron-vendor.mjs`, `electron/vendor/std.d.cts`, `tests/electronVendor.ts`: the main process's std bundle includes `vault-contact`.
- `components/layout/Layout.tsx` `FieldPair`, `layout.css` `.layout-field-pair` (new shared piece, catalog line in `components/README.md`): two fields in equal columns with the md field gap, one column under 32.5rem. No other site in the app placed two fields side by side, so nothing else moved onto it.
- `features/settings/components/VaultTab.tsx`: the Contact details section. Its rows: name, the address under it ending with the country (or the email, else the phone, when no address is saved: an addition the owner did not ask for), "Saved …" at the end, row click opens the dialog, last row "Add contact details" with "Add". The three sections now share one `VaultSection` (rows, skeleton row while loading, Add row, the could-not-read error with Retry) and one `useItemDialog`; before, Passwords and Keys each had their own copy.
- `features/settings/components/vault/ContactDialogs.tsx` (new): one `ContactDialog` for add ("Add contact details") and edit (the item's name as title, quiet danger "Delete details" at the footer start, confirm `Delete “Alex Morgan”?` / `Arden can’t fill in forms with these details again.`). "Save details" is off until Name is filled, and in edit until something changes. A refused field shows its reason once it was left or Save was pressed. Save failure shows the shared "Arden could not save it. Try again."
- `domain/vault/vaultContacts.ts` (new): the dialog's form, its read (`incomplete`, `unchanged`, `refused` with every field's message, `ready`) and the row's line.
- Tests: `tests/vaultContacts.test.ts` (8: round trip, edit by id clears a blank field, a vault from before contacts loads, limits including 64 items, unreadable documents, the broker's list and its refusal to touch the document, the dialog's reads, the row line); `tests/vaultKeys.test.ts` expects `contacts: []` in the list.
- `docs/vault/contact-live-check.mjs` (new): the live check.

## Acceptance checklist

| # | Requirement | Result |
|---|---|---|
| 1 | Fourth section after Passwords and Keys; no Cards | pass: shots p01 |
| 2 | Item fields; City + Postal code and State or region + Country share rows | pass: shots p06, p07; measured in the rig at 1440 wide: City 476–714, Postal code 726–964, both at y 578; State or region 476–714, Country 726–964, both at y 643; the full-width fields span 476–964 |
| 3 | Row: name, address ending with country, "Saved …", row click opens edit, Add row | pass: shots p01, p02; capture log; live check |
| 4 | Buttons and confirm wording | pass: capture log `Delete “Alex Morgan”?Arden can’t fill in forms with these details again.`; shots p07, p08 |
| 5 | Only Name required; email "@"; phone characters | pass: std and app tests; shot p06c (both errors shown); live check refused an email without "@" and wrote nothing |
| 6 | Stored in the same encrypted vault; engine cannot read or write the document | pass: `vaultContacts.test.ts` "the engine's broker" |
| 7 | Old vault files without contacts load | pass: test "a vault from before contact details loads with none" |
| 8 | All states, light and dark | pass: shots p01–p08 (28 files) |
| 9 | Agent reads them in full with the forms rule; no card, no Touch ID, not scrubbed | pass in unit tests (engine `vaultListText`, app broker list). Not shown live: the live check drives the page and the bridge, not a model run |
| 10 | Base prompt does not block contacts | pass: wording checked, unchanged |
| 11 | Tests in both repos | pass, see Commands |
| 12 | Live check in the real dev app, throwaway profile | pass: 10/10 |

## Live check

`bun run dev --ephemeral --remote-debugging-port=9335` (from `apps/desktop`, stopped afterwards), then `node docs/vault/contact-live-check.mjs 9335 .local/demos/vault/live-step3`:

```
PASS the bridge has the contact calls
PASS a new profile has no contact details
PASS the section shows with its Add row
PASS the row shows the name and the address ending with the country
PASS the bridge lists every field: [{"id":"9f10217058e113713f9d2314","name":"Alex Morgan","email":"alex@example.com","phone":"+44 20 7946 0958","addressLine1":"12 Marsh Lane","city":"Bristol","postalCode":"BS1 4DJ","country":"United Kingdom","savedAt":"2026-11-17T05:47:48.159Z"}]
PASS an email without @ is refused and nothing is written
PASS an edit keeps the id, adds the new fields and removes the cleared one: [{"id":"9f10217058e113713f9d2314","name":"Alex Morgan","email":"alex@example.com","addressLine1":"12 Marsh Lane","addressLine2":"Flat 2","city":"Bristol","postalCode":"BS1 4DJ","region":"England","country":"United Kingdom","savedAt":"2026-11-17T05:47:52.048Z"}]
PASS the row shows the edited address
PASS the confirm names the item
PASS deleting removes it
10/10 passed
```

The first attempt ran before the page had loaded and stopped at its first form step; nothing had been saved.

## Blast radius

- `VaultTab.tsx`: Passwords and Keys now render through the shared `VaultSection` and `useItemDialog`, same rows, states and dialogs as before. Shown: shots p01 (both sections above Contact details), p03–p05 show the Keys section above; the live check's shots show the empty Passwords and Keys sections.
- `FieldPair`: new, one consumer (the contact dialog). Shown: p06, p07.
- `list_vault`: the answer gains `contacts`. The engine of this branch accepts it; an engine without `5fd7414` refuses the whole list (its decoder is strict), which would also stop `vault_use_key`. So the app change must ship with the engine pin that includes `5fd7414`, which `just check`'s pin step already enforces.
- `vault_list`: its text gains a third part; its preview counts with `countOf` ("1 key, 1 password, 0 contacts", was "1 keys, 1 passwords").
- Credential broker: one more host-only document.
- The Electron std bundle gains one entry.
- Owner decisions followed: VAULT_RESEARCH "Decisions" (four sections, the six address fields, the agent reads contacts, no Touch ID, row click opens the item).

## Commands run

App (each part of `just check` separately; the pin step is the expected failure and was not run):

```
node tooling/main-process-deps.mjs        # ok
bun run check:recipes                     # ok
bun run --cwd apps/desktop typecheck      # ok
bun run --cwd apps/desktop test           # ok (94 pass, 0 fail; vaultContacts 8)
bun run --cwd landing typecheck           # ok
bun run css:tokens / css:rows / check:ios / css:spin / css:loops / css:layers   # ok
bun run --cwd apps/desktop check:compiler # ok
bun run lint / format:check / knip / depcruise   # ok
npx tsc -p apps/desktop/electron/tsconfig.json --noEmit   # ok
```

Engine: `typecheck:libs`, `typecheck:server`, `lint`, `format:check`, `knip`, `depcruise`, `check:tells`, `check:decision-words`, `test:libs` (std 34) and `test:server` (1215 passed, 13 skipped) all pass; `just build` done so the dev app ran this engine.

Screenshots: `.local/demos/vault/shots-step3/` (28 files, light and dark): p01 rows, p02 row hover, p03 empty, p04 loading, p05 could not read, p06 add empty, p06b add filled, p06c refused fields, p06d add save failed, p06e after add, p07 edit, p07b after edit, p07c edit save failed, p08 delete confirm. Rig: `.local/demos/vault/` (`main.tsx` with an in-memory contact store, `capture-step3.mjs`). Live shots: `.local/demos/vault/live-step3/`.

## Not done, and why

- Nothing pushed or pinned (as asked). Until the engine commits land on the engine's `main` and `just engine pin` runs, `just check` fails on its first step.
- The agent reading contacts is proven by unit tests on both sides of the broker, not by a live model run.
- A delete that fails in the edit dialog has no screenshot ("Couldn’t delete them. They’re still saved.").
- Several items may share a name; they are told apart by id. Nothing refuses a duplicate.
- The development ledger is in this worktree's `.local/ledgers/vault-step-3-contacts` (as in step 2).
