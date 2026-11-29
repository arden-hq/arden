# Vault step 1: Passwords

Date: 2026-11-17. Branch `tim/vault`. Draft: Paper file "Arden — Vault", https://app.paper.design/file/01M7JKMF1NFR23QD96M0PQJCDW (light artboards 8N-0, 1NA-0, 1QM-0, 1TC-0, KF-0, 1SC-0 compared).

The owner's words:

- "i think in it's own page, but all the passsords must be there"
- "i don't quote like inline 'edit' button. maybe we might do the same on row click?"
- "'add new' and 'edit existing' must be different cards i guess"
- "why useone can't add a password manually tho?"
- "also need to add this 'show password' eye icon"
- Saved passwords get a user name: "Yes, add it".

## What changed

Store and bridge (Electron main process):

- `apps/desktop/electron/site-secrets.cjs`: a saved password may have a `userName` (one line, at most 256 characters, trimmed; blank means none). `list()` returns it; the value is never listed. `save()` without `value` keeps the saved password, its time and its place in the list, and changes only the user name; it needs a saved password to change. `save()` without `userName` keeps the saved one; an empty one removes it. Old records without a user name load, list, fill and delete as before. A stored user name that is not text makes the store unreadable (same rule as the other fields).
- `apps/desktop/electron/browser-ipc.cjs`: `saveSiteSecret` passes `userName`.
- `apps/desktop/src/global.d.ts`: `saveSiteSecret` takes optional `value` and `userName`; `SavedSiteSecret` has `userName?`.

Shared components:

- `components/ui/Input.tsx`: every `type="password"` Input gets the show/hide eye at its end, with no prop (after review; the first version had an opt-in `revealable` prop) ("Show password" / "Hide password", `aria-pressed`). It only flips the field's own `type`; nothing saved is read back. The eye and Clear share one field-end button class, renamed `arden-field-clear` → `arden-field-action` (`design/foundation.css`).
- `design/foundation.css`: a field shell without a leading glyph now gives its text the full width (`:not([data-start])` → `minmax(0, 1fr) auto`). Before, the only shells were SearchInput (always has a start glyph) and the palette's command field (its own column rule), so this case was never drawn; the eye exposed it.
- `components/layout/SettingsRows.tsx`: `SettingsDataRow onOpen` makes the whole row one button that opens its item.
- `components/icons.tsx`, `iconData.ts`: `View`, `ViewOff` (eye), `LockPassword` (Vault tab).
- `components/README.md`: catalog lines for the eye and `onOpen`.

Feature:

- `stores/types.ts`: `SettingsTabId` adds the app-local `"vault"`.
- `features/settings/components/settingsTabs.ts`: "Vault" tab in Capabilities, after Permissions, icon LockPassword.
- `features/settings/components/VaultTab.tsx` (new): the Passwords section. Rows show the site, the user name under it, "Saved …" at the end; a row click opens the edit dialog; the last row is "Add a password" with "Add". Empty shows only the Add row; loading shows a skeleton row; a failed read shows "Couldn’t list the passwords" / "Arden couldn’t read them just now." with Retry.
- `features/settings/components/vault/PasswordDialogs.tsx` (new): `AddPasswordDialog` (Site, User name, Password with the eye; "Save password") and `EditPasswordDialog` (title is the site; User name; Password with placeholder "Saved. Type a new password to replace it.", no eye; quiet danger "Delete password" at the footer start with the confirm popover `Delete “github.com”?` / `Arden can’t sign in to github.com with it again.`; "Cancel", "Save password"). Save failure shows "Arden could not save it. Try again."
- `features/settings/lib/vaultPasswords.ts` (new): what the Site field accepts (`siteOriginOf`: a host or an https address, stored as its origin like the chat card; http, other schemes and credentials are refused with "Use an https address, such as github.com."), and the save request each dialog sends.
- `features/settings/components/SiteSecretsSection.tsx`: deleted; `PermissionsTab.tsx` no longer lists passwords.
- `features/chat/components/SiteSecretCard.tsx`: a "User name" field above the password; the password field has the eye. An empty user name keeps one saved before (the agent may ask again for a new password).

Tests: `apps/desktop/tests/siteSecrets.test.ts` (new, 6 tests: user name saved and listed without the value, old records, keep-value edit, replace, refusals, unreadable store), `apps/desktop/tests/vaultPasswords.test.ts` (new, 7 tests: site parsing, add and edit requests). No tests existed for these files before.

## Decisions

- A password added from the Vault page is saved under the secret name `password`, the name the agent's `browser_ask_secret` tool uses by default, so the agent finds it without an engine change.
- Editing without a new password keeps the saved one (the value never comes back to the renderer).
- Group and icon: Capabilities (next to Permissions, where the list lived), LockPassword.

## Acceptance checklist

| # | Requirement | Result |
|---|---|---|
| 1 | Vault is its own Settings page (`"vault"`, in `SETTINGS_TABS`) | pass: shots 01 |
| 2 | All saved passwords are there; old Permissions placement and its code removed | pass: `SiteSecretsSection.tsx` deleted, `PermissionsTab.tsx` diff |
| 3 | No inline Edit or Delete; a row click opens the item | pass: the row is a button (capture log "github row role=button count=1"), shots 02, 08 |
| 4 | Add and edit are separate dialogs | pass: shots 06, 08 |
| 5 | Add a password from the page (Site, User name, Password; "Save password") | pass: capture log shows the save request `{origin:"https://news.example.com", name:"password", userName:"alexmorgan", value}` |
| 6 | Show-password eye, shared, on every password input; never shows a saved password | pass: shots 06b, 10b, 14, 16-*; `type=text`, `aria-pressed=true` after the click |
| 7 | User name in store, save, list and chat card; old records still work | pass: `siteSecrets.test.ts`, shots 01, 10 |
| 8 | Site takes a host or https address; non-https refused | pass: `vaultPasswords.test.ts`; shot 07b, Save disabled for `http://github.com` |
| 9 | Edit dialog copy, Delete password + confirm popover | pass: shots 08, 09; popover text from the capture log |
| 10 | States: empty, loading, could not read, save failed | pass: shots 03, 04, 05, 07 |
| 11 | Edit keeps the saved password when none is typed | pass: capture log `{"origin":"https://github.com","name":"password","userName":"alex.morgan"}` (no value); test |
| 12 | `just check` passes; tests next to the existing ones | pass, see Commands |
| 13 | No engine change; works with the pinned engine | pass: no file outside `apps/desktop` and `docs/vault` changed; `just check` checks the pin |

## Blast radius

- `Input` (every consumer): the eye appears only on `type="password"` Inputs, listed under "Review fixes". The class rename touches only Input's own Clear button. The new shell rule applies only to shells without a start glyph: SearchInput always has one (unchanged); the palette's command field keeps its own one-column rule, which comes later in the same layer and wins. Shown: add dialog and chat card (shots 06, 06b, 07, 10, 10b).
- `SettingsDataRow` (25 files name it): without `onOpen` it renders the same `div` as before. Shown: Vault rows (shots 01, 02).
- `SiteSecretCard`: one more field; save request adds `userName` only when typed. Shown: shots 10, 10b.
- Store `site-secrets.cjs`: callers are `browser-ipc.cjs` (save/list/delete) and `browser-secret-fill.cjs` (names/resolve/values, unchanged, its guards untouched). Old-record path covered by tests.
- Permissions tab: loses the section; nothing else changed there.
- Owner decisions followed: VAULT_RESEARCH "Decisions" (own page, row click, eye only on typed secrets, user name not secret); `docs/copy.md` (sentence case, specific labels).

## Commands run

```
just install                         # exit 0
just check                           # exit 0, last lines:
  ✔ no dependency violations found (1958 modules, 8759 dependencies cruised)
  ‼ 2 known violations ignored. Run with --no-ignore-known to see them.
  (desktop tests inside it: 57 pass, 0 fail)
cd apps/desktop && bun test tests/siteSecrets.test.ts tests/vaultPasswords.test.ts
  13 pass
  0 fail
  66 expect() calls
  Ran 13 tests across 2 files.
```

Screenshots: `.local/demos/vault/shots/` (29 files, light and dark): 01 rows, 02 row hover, 03 empty, 04 loading, 05 could not read, 06 add, 06b add with the password shown, 07 save failed, 07b http site refused, 07c after add, 08 edit, 08b after an edit (light), 09 delete confirm, 10 chat card, 10b chat card with the password shown. Rig: `.local/demos/vault/` (`main.tsx`, `capture.mjs`): the real App and Settings modal built with the app's Vite config, on the repo's demo daemon (`apps/desktop/demo/builder/daemon.ts`) with an in-memory password store in place of the Electron one. The real app and its profile were not started or touched. The chat card is the real `SiteSecretCard` mounted alone in the `board-approval-card` frame, not inside a chat.

## Review fixes (second round)

The independent review found five defects. All are fixed in commit 748c1d4; the lead's commit d6876f4 made the chat card show the tool's own words ("Save" / "Not now").

1. **Adding no longer overwrites.** Every hand-added password is saved under the name `password`, so a second add for the same site replaced the first and wiped its user name. Now the add dialog sends `onlyNew`, and the store (`site-secrets.cjs`, the rule's owner, in the main process) answers `"exists"` and writes nothing. The dialog shows "github.com already has a saved password. Open it to change it." under Site and disables Save until the site changes (shot 15; the rig log shows the one save request and no write). The agent's card has no `onlyNew`, so asking again still replaces the value (test).
2. **Every password input has the eye.** It now comes from `Input` itself for every `type="password"`, so no site can forget it and there is no local copy. Sites, each shown light and dark:
   - Vault add dialog, Password (shots 06, 06b)
   - Vault edit dialog, Password (shot 14; the field only ever holds newly typed text)
   - Chat password card, Password (shots 10, 10b)
   - Settings → Models → Add a server, Key (`EndpointFields.tsx` KeyField; shots 16-input-server)
   - Settings → Advanced, decision model header Value (`EndpointFormBlock.tsx`; shots 16-input-editor)
   - Settings → Connections, MCP secret value (`mcp/editors.tsx` SecretEditor; shots 16-input-editor)
   - Settings → Connections → GitHub, personal access token (`mcp/GitHubConnection.tsx`; shots 16-input-github)

   A search for `type="password"` finds no other site, and bare `<input>` is banned by `contracts/components.mjs`.
   The 16-* shots mount each real component alone (the dialog, the editor, the form block, `GitHubManage`) because the demo daemon cannot serve the Connections, Advanced and Models tabs.
3. **Secret names are shown.** When a secret is not called `password`, its name shows as a tag on the row, as the meta in the edit dialog head, and in the delete confirm (`Delete “otp” on github.com?`). Shots 11, 12, 13.
4. **Store limits have tests:** the 64-entry cap, editing when the store is full, a 65-entry document is refused, a 4,096-character value is accepted and 4,097 refused, a 256-character user name is accepted and 257 refused.
5. **Small fixes.** "github.com." is stored as `https://github.com` (test). `SettingsDataRow` types now forbid `end` and `endKind` on a row with `onOpen` (a union type, not a comment).

Tests: `tests/siteSecrets.test.ts` 9, `tests/vaultPasswords.test.ts` 10, all passing. `just check` exit 0.

## Not done, and why

- The independent reviewer step: the lead runs it.
- I did not run the real Electron app myself. It can be run safely with `bun run dev --ephemeral` (a throwaway data folder; see `apps/desktop/scripts/dev.mjs`), and the lead is doing the live check that way. My screenshots use the rig under `.local/demos/vault/`.
- The agent cannot read the user name yet: `browser_ask_secret` and the agent's list are engine changes, out of scope here.
- The rig shows a "Couldn’t open browser tabs" toast in the corner: the demo daemon has no browser. It is not part of this change.
