# Vault step 4: Payment cards

Date: 2026-11-17. App branch `tim/vault` (this worktree). Engine branch `tim/vault` in `../engine-vault`, commits `e891616`, `6afead9`, `155268f` on top of `fa03c75`; engine head `155268f`. Draft: Paper file "Arden — Vault", light artboards 8N-0 (Cards section), FU-0 (add), HJ-0 (edit), 1U7-0 (save failed), 214-0 (delete confirm), 15T-0 (pay), 166-0 (the system's Touch ID dialog), 167-0 (settled line), 2AO-0 (unknown payment company).

The owner's words: "cards would be nice"; Stripe Link is out, "we're not in us/canada"; payment frames, "we need to fix that".

## How it works

1. The owner saves a card in Settings → Vault → Cards: Card number, Expires, Security code (with the eye), Name on card, Billing address (one of the saved contact details, or none). It is stored in the same encrypted vault file, in its own document (`vault-cards`) that the engine's broker may not read or write. The renderer and the engine get the safe fields only: brand, last 4, expiry, name on card, and the billing contact (the engine gets its name).
2. The agent calls `vault_list` (cards listed by id, "Visa ending 4242", expiry, name, billing name), then `vault_pay` with the card id, the amount and currency the page shows, the shop's origin, the tab and a reason. The engine checks the tab is on that shop and raises the card "Pay $84.20 at booking.com?" / "Visa ending 4242" / the reason / "Arden read the amount on the page.", with "Pay with Touch ID" and "Deny". No approval mode, rule or helper answers it; with nobody there it waits in the chat; a read-only run is refused.
3. "Pay with Touch ID" asks the Electron main process (`vault:payWithCard`, main window only). The main process checks the card, that the tab is still on the shop, prompts Touch ID with "pay $84.20 at booking.com, the amount Arden read on the page" (macOS shows "Arden is trying to pay $84.20 at booking.com, the amount Arden read on the page."), checks the tab again, and only then opens the approval: that card, that tab, 10 minutes, ended at once when the tab leaves the shop's address. Then the card answers the engine. If Touch ID did not confirm, the card stays with a line saying so. If this Mac cannot prompt for Touch ID, the card says "This Mac can’t ask for Touch ID, so Arden can’t use saved cards." and offers only "Deny".
4. The agent fills with `browser_act` action fill, a node ref and `card: {id, field}` (number, expiry, security_code, name), never a value. The main process types it (`browser-card-fill.cjs`) under the rule below, and marks the tab as for passwords.
5. A frame from an address Arden does not know is refused with its address; the agent asks with `vault_allow_payment_frame`. Before the card is raised, the main process checks (browser operation `card_frame`) that the tab's focused card field really is in a frame from that address placed directly in the shop's page; otherwise the tool is refused. The card "Give your card to pay.example.com?" ("The card fields on booking.com come from pay.example.com." / "Arden does not know this payment company.") has "Allow once" and "Deny". Allow once checks the frame again and adds that address to the open approval only (`vault:allowCardFrame`; refused when no payment is open on that tab or the frame check fails).
6. Once the card is answered, it settles to one line: "Approved $84.20 at booking.com with Visa ending 4242", or "Pay $84.20 at booking.com, denied".

### The fill rule (VAULT_RESEARCH 6a)

Arden types one card field only when all hold, checked in the main process at each fill:

- an approval for this card is open on this tab (Touch ID, under 10 minutes, tab never left the shop) and the snapshot's profile, origin and revision still match;
- the page is the approved shop (read in a private script world, and from the browser);
- the focused field is an `input` (text, tel, number or password type, not disabled or read-only) that says it is the card field named: `autocomplete` cc-number / cc-exp / cc-exp-month / cc-exp-year / cc-csc / cc-name, or a well-known name or id (cardnumber, cvc, exp-date, …);
- when the focus is in a frame: the frame is https (or plain http on this Mac, as browsers treat it), its `location.ancestorOrigins` is exactly the shop (directly in the shop's page), its own focus is not another frame (one level too deep), and its origin is on the built-in list or allowed once by the owner;
- the number and the security code go to one place: the shop's page or frames of one address; the expiry and the name on the card go to that place or to the approved shop's own page (they are not secret: the agent reads them in `vault_list`), never to a frame of another address. Checked over all the checkout's fields before any is typed (`vault-card-pay.cjs` `cardPlaces`, changed 2026-11-17 for Cybersource Microform, whose expiry is an ordinary field on the shop's page);
- right before typing, the same check runs again in the same place (the page may have moved focus or sent the frame elsewhere).

The checks run in a private script world (`Page.createIsolatedWorld`) of the shop's page and of the frame; a frame from another site is reached through its own debugging session, attached once and kept (detaching it dropped the browser daemon's view of the frame, found in the live check). The expiry takes the field's shape: one field "08/28", "08 / 28" when its placeholder spaces the slash, "08/2028" when it asks for YYYY; a month field "08"; a year field "28", or "2028" when it holds 4 digits. Expiry lists (`select`) are not typed: the agent is told to choose them before the first card field. Passwords are unchanged: the password fill still refuses every frame.

Built-in payment company list: `https://js.stripe.com` only. Source: Stripe's own loader `@stripe/stripe-js` 7.10.0 loads from that origin and recognises its card frames by it (bundled in `~/src/refs/codex-desktop-26.1013/app/webview/assets/pure-*.js`). No other host could be confirmed from local code, so the "Give your card to …?" card covers the rest.

### After a card field is typed

What the model can and cannot read, for each field (after the second security review):

| After Arden types | The model can read | The model cannot read |
|---|---|---|
| the number | the result "Typed the Visa ending 4242's number…"; the card's safe fields from `vault_list` | the number: scrubbed from every tool result of that tab for the tab's whole life, in any spacing (its digits in order with up to three non-letter, non-digit characters between any two), before a snapshot is cut to size; and no page read of the tab shows any text field's value |
| the expiry, the name | what `vault_list` already gives (expiry, name on card) | the typed field values in page reads (left out like every text field's value) |
| the security code | nothing about it | the code: no page read of the tab shows a text field's value (snapshots of every mode, page after an action), no screenshot of the tab is taken for its life, and the code is never matched as text, so no tool result changes because of it (the reviewer's "#000.001.….999" URL comes back whole) |

For the rest of the tab's life, one gate decides every browser operation in that tab, default deny (`electron/browser-card-gate.cjs`, third review). Allowed: a whole-page snapshot (no scope selector; field values left out, number scrubbed, its targets read from the scrubbed page), a click on an element by a ref from a snapshot, the keys Enter, Tab and Escape, scrolling, the fill of the card's own fields (while the approval is open), waits for a duration, for the page to load or for its address, closing the tab, and the main process's payment-frame check. Refused: anything that takes a selector, script, URL, text to type, file or pointer coordinates, screenshots, and every other operation or action, including any added later (a test fails while an operation or action has no entry in the table). The number stays scrubbed. The pages the card was typed on are removed from the tab's history once the tab leaves them, so Back cannot restore their form values, and a tab that sleeps keeps no form state (`pageState`) to wake with. Card fills are never learned as browser procedures.

Why not a scrub of the code: a 3 or 4 digit code matched as text tells the model which number it is (the review's proof). Why not hiding the typed fields with `aria-hidden` from the private world, the first fix tried: agent-browser's snapshot still showed the field and its value (live check), so every text field's value is left out of the snapshot text instead, by its shape (`- textbox "…" [ref=…]: value`), never by the value.

## The security boundary for cards

- **The boundary:** the card number and security code never leave the Electron main process except as keystrokes into the field the fill rule allows, on the shop the owner approved with Touch ID, for 10 minutes or until the tab leaves the shop. The engine, the model and the renderer never receive them: no broker operation or IPC answer carries them (tested), and the engine's list decoder refuses a card with any extra field.
- **Not the boundary, last guards:** the number scrub (a page can show the number in a form the pattern does not match: a truncated prefix, digits split by more than three characters), and leaving text field values out of snapshots by their line shape (a page could show a typed value as plain text, for example in a summary; the number is still scrubbed there, the code would not be: no checkout echoes the security code, but it is a page's choice).
- **What Arden cannot check:** the amount. The amount and shop on the pay card and in the Touch ID prompt come from the agent; Arden checks the shop's address against the tab, but cannot check the amount against the page or what the shop then charges. The settled line therefore says "Approved $84.20 …", not "Paid" (the draft 167-0 said "Paid"; Arden cannot see whether the shop charged the card).
- **As for any online purchase,** the approved shop's page gets the real card, and so does a payment frame the owner allows once.
- **Remaining window:** the field is checked again right before typing, and after typing Arden confirms in the private world that the text went into the very element it checked (still focused, holding the typed digits); if not, the outcome is reported unknown and the tab is locked as if the card was typed. One debugger round trip still separates the second check from the keystrokes.

## What changed

### Engine (`../engine-vault`)

- `libs/std/src/vault-card.ts` (new export `@arden-hq/std/vault-card`): Luhn, brand from the prefix (Visa 4; Mastercard 51–55, 2221–2720; American Express 34, 37; "Card" otherwise), `readCard` (every refused field at once; number 12–19 digits, Amex 15; expiry this month or later; code 3 digits, 4 for Amex; name required; billing optional), `readCardChange`, `cardFieldIssue`, `cardSafeFields`, `cardTitle`, `expiryText`, `cardNumberSpellings`, `readAmount` ("84.20" USD → "$84.20", decimals checked per currency). Tests `libs/std/test/vault-card.test.ts` (8).
- `credentials/vault-keys.ts`: strict `cards` in the list (id, brand, last4 4 digits, expiry MM/YY, name, billing name).
- `tools/vault-cards.ts` (new): `vault_pay` (card `vault_card_pay`), `vault_allow_payment_frame` (card `vault_card_frame`), `payDecision`, `cardLines`. `tools/vault.ts`: `vault_list` lists cards and registers the two tools. `browser-parameters.ts`, `browser/service.ts`, `browser.ts`: `browser_act` `card`. Protocol: card kinds in `tools/display.ts`, field labels in `chat/approval-presentation.ts`, words in `views/tool-words.ts`; catalog and summaries.
- `prompts/authored/chat/base.md`: "Never ask for a card number or security code in chat, and never type one yourself. To pay, use a card the user saved … If a shop or bank asks for something the Vault does not hold, such as a one-time code, stop and tell the user." The same is in `vault_pay`'s description and its result.
- Tests `test/vault-cards.test.ts` (7): list with safe fields only; a list carrying a number or code in any field refused; a payment needs the owner in every mode, refused read-only; the pay and frame cards; the fill instructions; `browser_act` takes a card only as a fill without a value. `vault-keys.test.ts` updated for the cards line.

### App (this repo)

- `electron/vault-cards.cjs` (new): the store (32 cards; a number already saved answers "exists"; an edit changes expiry, name and billing only; an unreadable document refuses).
- `electron/vault-card-pay.cjs` (new): approvals (`approve`, `grantFor`, `allowFrame`), the 10-minute window and leaving the shop, `frameDecision`, `placeAllowed`, the payment company list, `touchIdFor` (the one injected Touch ID; the stand-in only when not packaged and `ARDEN_EPHEMERAL=1` and `ARDEN_TOUCH_ID_STANDIN` is approve or deny).
- `electron/browser-card-fill.cjs` (new): the guarded fill and `parseCardFill`. `browser-secret-fill.cjs`: card fills share the password's mark (screenshot refusal, typing lock, scrub), plus the key-press allowlist, the number pattern and the code scrub; the password path is unchanged (its preamble moved into the shared `checkedTab`). `browser-tool-host.cjs`, `browser-ipc.cjs`: the `card` operation, `useCardPayments`, `findAgentTab`.
- `electron/vault-host.cjs`, `credential-vault-broker.cjs`, `ipc-contract*.cjs`, `main.cjs`, `src/global.d.ts`: the cards document host-only; `list_vault` adds cards; IPC `listCards`, `addCard`, `changeCard`, `deleteCard`, `canPayWithCard`, `payWithCard`, `allowCardFrame` (main window only; refusals come back as words: no_touch_id, cancelled, shop, tab, no_card, amount, no_approval).
- Renderer (commits c0922a8, 4bc73c3, 5f62786): `Select` takes a label (catalog line); `VaultTab.tsx` Cards section; `vault/CardDialogs.tsx`, `domain/vault/vaultCards.ts`; `domain/approval/vaultCardApproval.ts`, `features/chat/components/VaultCardCards.tsx` wired in `ApprovalBanner`; settled lines in `domain/approval/doneAction.ts` with the `cardPayment` decoder in `stores/tool-result-extensions.ts`.
- Tests: `tests/vaultCards.test.ts` (26: store, broker never answers a value, Touch ID door, each 6a case, frame changed under the fill, expiry shapes, approval with Touch ID, window ends at 10 minutes and on leaving, Allow once, scrub in every spelling, key presses), `tests/vaultCardViews.test.ts` (10), `vaultKeys`/`vaultContacts` tests expect `cards: []`.
- `docs/vault/card-live-check.mjs`, `docs/vault/card-edges.mjs` (extended).

## Acceptance checklist

| # | Requirement | Result |
|---|---|---|
| 1 | Card in the same encrypted vault; safe list; engine and renderer never get number or code | pass: `vaultCards.test.ts` (broker, store), engine strict decoder test, live check (renderer list) |
| 2 | Cards section between Keys and Contact details; add / edit / delete / save failed / delete confirm; light and dark | pass: shots c01–c08 |
| 3 | Touch ID in main before each use, reason with shop and amount; no prompt possible → only Deny | pass: tests "Touch ID names the shop and the amount", "no Touch ID…"; shot c11. The real prompt: not checked (owner, below) |
| 4 | `vault_pay`, `vault_list` cards, frame card, purchase always waits for a person | pass: engine tests; live check |
| 5 | Fill on the page and in frames under 6a, private world, expiry shapes, screenshot refusal, scrub | pass: unit tests per case; live check 20/20 |
| 6 | Window: 10 minutes or leaving the site | pass: unit tests; live check (shop B refused before its own payment) |
| 7 | Settled line | pass: shot c13 (wording "Approved", see boundary) |
| 8 | Prompt and tool descriptions | pass: base.md, `vault_pay` description and result (engine test) |
| 9 | Tests, live check, shots, card-edges, report | pass |

## Live check

`ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336` (from `apps/desktop`, stopped afterwards), then `node docs/vault/card-live-check.mjs 9336 .local/demos/vault/live-step4`. A scripted local model drives a real run: it lists the Vault, pays at three local test shops and fills by card id. Last run (after the second security review): 22/22, including "page reads after a card was typed show no text field's value", "a URL listing every 3-digit number comes back whole", "screenshots stay refused after the tab left the page the card was typed on" and "no page read holds the security code". The same app then ran `docs/vault/key-e2e.mjs`: 14/14. After the third review (the gate): `card-live-check.mjs` 23/23, `key-e2e.mjs` 14/14, `card-edges.mjs` 30/30. The list below is the first review's run:

```
PASS the test card is saved through the Vault bridge
PASS the renderer's list has the safe fields only
PASS this Mac (or the stand-in) can ask for Touch ID
PASS the run finished
PASS a pay card asked for each shop, with the amount and shop
PASS Touch ID (stand-in) approved each pay card in the main process
PASS shop A's page got the number: 4242424242424242
PASS shop A's single expiry field got its placeholder's shape: 08 / 40
PASS shop A got the security code and the name
PASS the snapshot shows the number and the security code fields as [saved secret]
PASS a screenshot of the tab is refused after a card was typed
PASS other typing on that page is refused
PASS leaving shop A ended the approval: shop B's fill before paying is refused
PASS an unknown payment frame is refused, named
PASS after Allow once, the frame from another site got the number
PASS a frame from a site not allowed is refused
PASS a frame inside a frame is refused
PASS nothing the model read holds the number in any spelling
PASS no tool result the model read holds the security code
PASS the transcript never holds the number
```

Earlier runs found two real faults, both fixed: detaching Arden's frame session made the frame disappear from the browser daemon's snapshots (now kept and reused), and the code scrub matched digits inside a snapshot id (now letters count as a boundary).

## Card edges

`docs/vault/card-edges.mjs`, extended to the pay card (plain, after a cancelled Touch ID, without Touch ID, docked) and the frame card (plain, refused): 30 rows, all pass (run again after the second review). Title, sentence and refusal line start at x 336 (16 docked); the last button sits 16px from the card's end and 16px from its bottom, light and dark. Numbers: `.local/demos/vault/card-edges-step4.json`.

## Blast radius

- `browser-secret-fill.cjs` (password fill): its guards are unchanged; the shared preamble moved into `checkedTab`; the mark gained codes and a card flag; the key-press allowlist applies only after a card. Shown: `siteSecrets.test.ts` passes unchanged.
- `browser-tool-host.cjs`: act parsing gains `card`; the generic act path skips a card fill.
- `list_vault`: gains `cards`. An engine without `6afead9` refuses the whole list (strict decoder), so the app must ship with the engine pin that includes it; `just check`'s pin step enforces that.
- `vault_list` text gains a fourth part; its preview adds "N cards".
- `Select`: new optional label; existing selects render as before (shots c06a).
- `VaultTab`: four sections through the shared `VaultSection` (shot c01). `ApprovalBanner`, `doneAction`, `tool-result-extensions`: new branches for the two card kinds only (shots c10–c13).
- Owner decisions followed: VAULT_RESEARCH "Decisions" and 6a; the decisions made for this step are below.

## Decisions (can be changed later)

- No Touch ID on this Mac: cards cannot be used, the card offers only Deny; no password fallback.
- One approval covers one checkout: that card on that tab for 10 minutes, or until the tab leaves the shop's address (exact origin), whichever is first.
- The security code is stored encrypted with the card.
- Brand by prefix; Luhn; code 3 digits, 4 for Amex. Name on card required, billing optional.
- A secure frame or shop is https, or plain http on this Mac (as browsers treat it); this is what lets the live check use local shops.
- The security code is never matched as text; page reads of a card tab show no text field values (second review).
- A card fill needs no browser card of its own beyond the normal fill approval (the pay card is the person's approval; the main process types nothing without it).
- The settled line says "Approved …", not the draft's "Paid …".

## Commands run

App (each part of `just check` but the pin step): `node tooling/main-process-deps.mjs`, `bun run check:recipes`, `bun run --cwd apps/desktop typecheck`, `bun run --cwd apps/desktop test` (146 pass, 0 fail), `bun run --cwd landing typecheck`, `css:tokens`, `css:rows`, `check:ios`, `css:spin`, `css:loops`, `css:layers`, `check:compiler`, `lint`, `format:check`, `knip`, `depcruise`, `npx tsc -p apps/desktop/electron/tsconfig.json --noEmit`: all ok.

Engine: `typecheck:libs`, `typecheck:server`, `lint`, `format:check`, `knip`, `check:tells`, `check:decision-words`, `test:libs` (std 42), `test:server` (1224 passed, 13 skipped): all ok; `just build` so the dev app ran this engine.

## Screenshots

`.local/demos/vault/shots-step4/` (48 files, light and dark): c01 rows, c02 row hover, c03 empty, c04 loading, c05 could not read, c06 add, c06a billing menu, c06b filled with the code shown, c06c refused fields, c06d already saved, c06e save failed, c06f after add, c07 edit, c07b after edit, c07c edit save failed, c08 delete confirm, c10 pay, c10b Touch ID cancelled, c10c tab left the shop, c10d docked, c11 no Touch ID, c12 frame card, c12b frame refused, c13 settled lines. Rig: `.local/demos/vault/main.tsx`, `capture-step4.mjs`. Live output: `.local/demos/vault/live-step4/`.

## Second security review (2026-11-17)

An independent review found the model could read the card back. Each finding and its fix:

1. **The number came back after history restore** (a tab that sleeps and wakes, or Back to the checkout, gives a fresh page holding the typed values and no mark). Fixed: the typed-card state hangs on the tab for its whole life (number scrub, screenshot refusal, no field values in reads); the typed pages' history entries are removed when the tab leaves them; a sleeping tab drops `pageState`. Tests: Back, sleep and wake, after navigation (`tests/vaultCards.test.ts`). Not live: the agent has no Back tool; Back was driven in the unit tests only.
2. **The security code scrub was an oracle.** Fixed: no text match for the code at all; page reads of a card tab show no text field's value. Tests; live check: the reviewer's URL comes back whole, the snapshot after typing shows `textbox "Security code" [ref=e6]` with no value, and no page read holds the code.
3. **The Touch ID stand-in** depended on variables, not on the profile actually used. Fixed: `ephemeral-profile.cjs` is the one place main moves the profile (`applyEphemeralProfile`), and the stand-in exists only when that profile is a folder `arden-ephemeral-dev-…` directly in the temp folder (`onThrowawayProfile`). The test runs main's own wiring with a stand-in app: variables alone, a packaged app, a kept `--profile=` folder and the home folder all get the system prompt.
4. **The amount was shown as fact.** Fixed: "Arden read the amount on the page." on the pay card (shots c10, light and dark) and in the Touch ID reason.
5. **The frame card claimed what was not checked.** Fixed: the frame is checked in the main process before the card is raised and again on Allow once; the sentence is "The card fields on booking.com come from pay.example.com." (shots c12).
6. **Two focused-field checks.** Fixed: one check (`browser-field-check.cjs`) in a private world for both; the password fill keeps its rules (a password field only, never a frame). Test: the password fill makes no main-world read.
7. **Snapshots were cut before the scrub.** Fixed: scrubbed (and field values left out) before `boundPageData`. Test.
8. **No proof the text landed in the checked element.** Fixed: confirmed in the private world after typing; otherwise outcome unknown and the tab locked. Test.

Found while fixing: the private-world `aria-hidden` marking (the review's preferred design) does not reach agent-browser's snapshot, so values are left out by line shape instead (item 2). The dev Electron's window-restore prompt after an earlier crash blocked relaunching; the live runs set `ApplePersistenceIgnoreState` for `com.github.Electron` and removed it again afterwards.

## Third security review (2026-11-17)

*Replaced by the fifth review below: the card tab now belongs to the owner. Kept as the record.*

The model recovered the security code and the number in 104 calls through CSS selectors: `browser_wait` condition `element` and the `browser_snapshot` `scope` option reached the page without the field-value drop, and React mirrors a typed value into the `value` attribute, so `input[autocomplete=cc-csc][value^="7"]` answered yes or no. The guard changed shape: one gate, default deny, for a tab a card was typed into (above). The separate card checks (screenshot refusal, typing lock, key list) are gone; the gate is their one implementation. Tests: the table case by case, the reviewer's oracle sent to Arden's own tool host (refused before the page is asked, the adapter never called), and the completeness test. Live check: 23/23, including the wait-element oracle, a scoped snapshot, the 3-digit URL, a screenshot and typing, all refused by the gate.

How to finish a purchase under these limits (in `vault_pay`'s description and its result): fill every other field of the checkout first (name, address, postcode, any field in the payment frame that is not the card), then the card fields, then click Pay; after the card is typed nothing else can be typed in that tab; if the shop then asks for more, stop and tell the user what it asks for.

## Fourth security review (2026-11-17)

*Replaced by the fifth review below: the card tab now belongs to the owner. Kept as the record.*

Filtering the snapshot text failed: Chrome puts a field's value into the accessible name of the elements around it (a table cell, a link, a heading, an option, a radio, a summary, a `role=` override, `aria-labelledby`), so `<td>CVC</td><td><input autocomplete=cc-csc></td>` printed `- cell "737"`. The premise changed instead of the filter.

**The rule.** In a tab a card was typed into, the model gets a page read (a snapshot in either mode, and the targets built from it) only when Arden has checked, right before the read and under the tab's lock, that no form control anywhere in the tab still holds the typed number or security code. Otherwise: "The card is still in the form, so Arden can't read this page yet. Click Pay with the ref you have, or wait for the page to change." The check (`browser-field-check.cjs` `cardStillInForm`) runs in a private script world of the top page and of every frame (a frame from another site through its own debugging session), over every `input`, `textarea`, `select` and `contenteditable` element, open shadow roots included. The frames hand their controls' digits to the main process only, which compares them with the typed card (a control holds the card when its digits contain the number or the code, so "737 " and "0737" count); nothing about them reaches the engine but yes or no. A frame that cannot be checked, a frame that navigates during the check, or any error counts as "still holds it".

**Why the yes or no is not an oracle.** The agent cannot put text of its own into any form control of a card tab: the card-tab gate refuses every typing, filling and selecting but the checkout itself. If an operation the gate allows ever lets the agent place text in a control, the rule breaks; the code says so where the rule lives (`refuseReadWhileCardInForm`).

**The flow** (vault_pay's description and result, vault_checkout's description): fill every other field, take one snapshot, then `vault_checkout` with the refs of the card fields and of the Pay button. Arden checks every card field first (approval, place, frame, kind) and types none if one is refused, then types them and clicks Pay in that one call: no read is needed, or possible, between the card and the Pay click. `browser_act` takes no card any more. After the click the agent waits for the page; once the page moved on (a new document, or the form unmounted and no control holds the card) reads work again and it can report the result. A shop that keeps the card in its form after Pay leaves the tab unreadable: the agent stops and tells the user.

**What the model can read, when.** Before the first card field: the checkout page as any page. Between the first card field and the end of the form: nothing (the checkout is one call). After the form is gone: snapshots (field values left out, the number scrubbed in every spacing), never a screenshot, for the tab's whole life; the security code has no text match anywhere.

Second layers kept: the number scrub and the field-value line filter on reads that are allowed. Proof: `docs/vault/card-read-check.mjs` runs the reviewer's page shapes through Arden's real tool host, the shipped agent-browser and headless Chrome: for each shape (table cell, layout and data tables, link, heading, row and gridcell, option, treeitem, radio, summary, dialog, `role=` overrides, `aria-labelledby`, shadow DOM, textarea, contenteditable, same-origin and cross-origin frames, a code padded to "0737 ") both snapshot modes are refused while the control holds the code and read, without it, once the form is gone; plus the real checkout, the SPA case and a form that stays: 60/60. Unit tests cover frames in the page's process, frames with their own target, a frame Arden cannot reach, a tab without a debugger, and the SPA case. The reviewer's own probe now reports no leak.

Runs after this review: `card-live-check.mjs` 28/28 (shop A's Pay unmounts its form, the SPA case, and reads come back; a table-layout shop keeps the card in its form after Pay and both read modes are refused; the frame shop's Pay goes to a thanks page and reads come back), `card-read-check.mjs` 60/60, `key-e2e.mjs` 14/14, `card-edges.mjs` 30/30, desktop tests 150, server tests 1225 (13 skipped). The live run also found that `vault_checkout` stopped the server from starting (a tool that changes state must declare its target); fixed, and an engine test now builds the card tools through the server's own checks.

Weak point added: a page control that happens to hold the code's digits (a phone number containing "737", say) keeps the tab unreadable until the page changes; the agent then stops and tells the user.

## Fifth security review (2026-11-17): the tab belongs to the owner

The fifth review read the card back four more ways: the tab list showed a card tab's address, and a form without a method submits with GET, so the address held `cardnumber=…&cvc=…`; an allowed read's `data.tab.url` showed `cvc=105`; the allowed wait for an address answered guesses; and the read refusal became a guess oracle when a shop's own "+" stepper let clicks put digits into a control. Every review found another channel because the agent kept some access to a tab that holds the card. So the access is gone.

**The rule.** Once Arden has typed any character of a card in a tab, that tab belongs to the owner for the rest of its life (`browser-card-gate.cjs`). The agent can only close it: every other operation is refused before any browser tool is asked, and the gate's table has an entry for every operation, so a new one cannot ship without a decision (a test fails while one is missing). A tab the page opens from such a tab is handed over too. This holds from the first typed character, also when `vault_checkout` fails half way.

**No address or title leaves the main process.** The agent's tool host and the permission notes get the browser manager through `agentManager`, whose tab list shows a handed-over tab as "Payment tab at booking.com" with the shop's origin as its address, no path, query, title, icon or permission request; `close` carries no address for it. The renderer (the owner's own browser pane) still shows the real tab. The renderer sends the engine browser scope requests with tab refs and session ids only.

**The number** of every card typed in the app session is scrubbed from every browser tool result of every tab, before a snapshot is cut to size, in every spacing: its digits in order, plain or full width, with up to three spacing characters between any two (spaces of any kind, dashes, dots, URL escapes such as `%20`). The security code is never matched as text.

**What the agent is told** (the result of `vault_checkout`, and its description): "Arden typed the card and clicked Pay on <shop>. Arden cannot read or use that tab any more. The user sees it in the browser. Ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank)." The tab is brought to the front of the browser pane (selected in the pane, without taking focus from another app). The chat keeps its settled line "Approved $84.20 at booking.com with Visa ending 4242".

**The cost, plainly:** Arden cannot confirm a payment itself. The owner looks at the browser and tells the agent.

**Removed** (no longer protecting anything): the read check of form controls, the field-value line filter, the history-entry removal, the dropping of a sleeping tab's page state, the list of allowed operations for a card tab. **Kept:** the number scrub (other tabs can still show the number, a confirmation page in a new tab for example) and the password marks (passwords unchanged).

**Smaller items:** the card is typed only into the top page or an `iframe` payment frame, never a `frame`, `object` or `embed`; the 10-minute approval is checked again right before each field (one that ran out types nothing); the "could not confirm" error says only "Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows."

**Proof:** unit tests (only close passes the gate; every operation has an entry; the tab list and close show no address or title, the GET-form address included; a tab opened from a handed-over tab is handed over; a checkout failing half way hands the tab over; the number scrub with `%20`, full-width digits and other tabs' results; the approval running out between fields); `docs/vault/card-read-check.mjs` 15/15, the reviewer's channels against the real tool host, agent-browser and headless Chrome (the GET form really puts the card into the address; the tab list, a read, the address wait, a load wait, a time wait, a click, a key, a screenshot and an open on the tab are all refused and leak nothing; close carries no address; the stepper shop cannot be clicked or read); `card-live-check.mjs` 28/28 in the real dev app; `key-e2e.mjs` 14/14; `card-edges.mjs` 30/30; desktop tests 146; engine server tests 1225 (13 skipped), std 42.

Weak points that stay: a download the shop's page starts from a handed-over tab is listed to the agent like any download of the chat (file name only); not changed here.

## Seventh round: disconnect, not refuse (2026-11-17)

The owner: "let's fix cards, but without workarounds … instead of fixing symptoms it would be great to fix root cause". The sixth review found the number scrub was a guessing oracle (the agent writes guesses on its own page and sees which comes back hidden), and that agent-browser's background process for the tab (`--session arden-<tabRef>`) kept a live connection a host-access command could drive (`agent-browser --session arden-<tabRef> snapshot`). Every earlier fix refused the agent on a tab that was still connected.

**Root cause.** The tab holding the card stayed attached to machinery the agent, or any program on this Mac, could drive; and Arden compared the secret with text the agent controls.

**The boundary now.** Before the first character of the card is typed, the tab is handed over: its CDP connection is closed and its agent-browser process is ended and confirmed gone, its files removed, and no connection can ever be made for that web contents, or for any page the tab shows later or opens. Arden then types and clicks Pay through its own debugger in the main process. Nothing compares the card with any text.

How a checkout runs (`browser-secret-fill.cjs:298`, `browser-card-fill.cjs`):

1. Connected, nothing typed: for each card field Arden clicks it by the agent's ref, checks it under 6a in a private world, and keeps it by the browser's node id (`findCardFields`); where each field may go (number and code to one place; expiry and name there or on the shop's page) is checked across all fields before the handover. The Pay button is focused by its ref and kept by node id (`findPayButton`); a Pay ref that takes no focus is refused (new agent-facing sentence: "Arden could not put the focus on the Pay button by that ref, so nothing was typed. Target the shop's Pay button from a fresh snapshot.").
2. Handover: `handOverTab` (`browser-card-gate.cjs:18`) sets the tab's `cardShop` and marks its web contents in the bridge, which closes every live connection to it (`browser-cdp-bridge.cjs:91`); `adapter.endSession` (`agent-browser-adapter.cjs:400`) runs the CLI's own `close` (allowed in Arden's policy for this, not sendable by the agent), kills the process if it lingers, confirms it is gone and removes `~/.agent-browser/arden-<tabRef>.*`. If it cannot confirm, nothing is typed (the tab stays handed over).
3. Disconnected: each kept field is found again by node id in a fresh private world, must still be the same card field, is clicked with the mouse where a click lands on it (frames: through the frame owner's box), and the focus must then be on that very node, in the same place, with 6a holding, before and again right after the page mark; then `Input.insertText` and the landed-text check as before. Pay is found again by node id and clicked the same way; if it is gone or covered the result is "could not confirm".

**Deleted:** the card number scrub (`redactNumbers`, the session-wide typed-number list, the number part of `scrubPage`) and the engine's unused `cardNumberSpellings`; the per-operation gate table, the operation and action lists it needed, `passGate`, `handedOverFrom`, `cardTyped`; the wait time/load selector rules that served the gate; the old tests for them. **Kept:** one default-deny check (`refuseHandedOver`, now also covering `permission`, which moved into the tool host), the agent's tab view, passwords exactly as they were (their own scrub and mark).

**Also fixed on the way:** the bridge closed its socket with a closing handshake, during which the peer could still send commands; it now cuts the socket at once and reads nothing after close (`browser-cdp-bridge.cjs:154`, `:200`). agent-browser's per-session stream server (a localhost WebSocket that lists tab titles and screencasts on connect) was not in the sixth review; it ends with the process. The dev build's profile (`~/Library/Application Support/arden-desktop`) is in the engine's secret folders. The throwaway `--ephemeral` profile lives in the temp folder and holds test values only; it is not added.

**Does the token in process arguments matter?** No, once the handover ran: the token was single use (the first connection takes it, `browser-cdp-bridge.cjs:274`), the server behind the port is closed, and nothing on this Mac holds another address for the tab. Proof: unit test (the port refuses connections after the handover); live check, from a plain shell with each `--cdp` address read from the process list during the run: "CDP WebSocket connect failed: Connection refused", and a raw WebSocket to it fails.

**Tests** (`tests/vaultCards.test.ts`, 43): no connection can be issued for a handed-over web contents, by any bridge, the live one closes, and one being made during the handover never comes out; a tab opened from a handed-over tab, and a new page of a woken tab, get no connection (real `BrowserManager`); the order click, focus, handover, end of session, then typing, and nothing through the agent's tool after the handover; the session's process is killed and confirmed gone and its files removed, another tab's left; a field that changed, moved, was covered or is gone after the handover gets nothing; Pay only when it is the same element; process not ended types nothing; the guesses the agent shows come back unchanged, and a source guard: only the store and the typing touch a card's number and code. Desktop tests 152 pass; engine server 1226 pass (13 skipped), std pass; app `just check` steps but the engine pin pass.

**Live** (throwaway dev app, `ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336`, stopped afterwards): `card-live-check.mjs` 47/47 (`.local/demos/vault/live-step4-r7c`), including for each of the three handed-over tabs: process gone and no file left, `agent-browser --session arden-<tabRef> snapshot` from a plain shell reads nothing of the tab (it starts a fresh process with its own blank browser), the old `--cdp` address is refused, the stream ports are closed; and the guesses page comes back unchanged. One earlier run failed only the harness's own sampling of the process list (fixed by reading it back to back). `card-read-check.mjs` 15/15, `key-e2e.mjs` 14/14. `card-edges.mjs` not run: no renderer file changed.

**Still open:** a command the owner allows to run with host access runs as the owner (see the top of the next section). The independent reviewer pass AGENTS.md asks for was not run in this round.

## Stripe's real card frames, test mode (2026-11-17)

The owner: "try real stripe payment frames in test mode". A local shop (`docs/vault/stripe-shop.mjs`, title "Checkout", no names) loads Stripe.js from js.stripe.com with Stripe's public sample test key from its documentation (`pk_test_TYooMQauvdEDq54NiTphI7jx`, docs.stripe.com/js/initializing) and the test card 4242 4242 4242 4242; Pay asks Stripe for a token or payment method and writes only "accepted: <brand> ending <last4>". No account, no money.

**What the real frames are** (read in headless Chrome): every card field is in an iframe from `https://js.stripe.com` placed directly in the shop's page (`location.ancestorOrigins` = the shop), each input declares itself (`autocomplete` cc-number, cc-exp, cc-csc; Card Element names cardnumber / exp-date / cvc, Payment Element number / expiry / cvc), `type=text`, placeholder "MM / YY". So all three shapes are inside the 6a rule as built: https direct-child frame on the built-in list, declared fields, one address. The iframes carry `role="presentation"`.

**Result per shape:**

| Shape | Arden's checkout on the real frame | In the real app, driven by the agent |
|---|---|---|
| Card Element (one frame) | works: Stripe accepted, "accepted: Visa ending 4242" (token) | fails: the agent gets no refs for the fields |
| Split Elements (three frames) | works: Stripe accepted (token) | fails, same reason |
| Payment Element, deferred mode | works: Stripe accepted (payment method) | fails, same reason |

**Why the app run fails: the agent cannot see inside Stripe's frames.** The shipped agent-browser (0.38.1-arden.3) expands an iframe in a snapshot only when its accessibility role is `Iframe` (`snapshot.rs`, `if node.role != "Iframe" || !node.has_ref`); `role="presentation"` makes Chrome report the frame as role none, so its content never appears and the agent has no node refs to give `vault_checkout`. Shown on a plain test page: the same cross-origin iframe with and without `role="presentation"` (with it, the input inside disappears from the snapshot). This is not Arden's card rule: the fix belongs in Arden's agent-browser patch (`apps/desktop/third_party/agent-browser/nested-frames.patch`): expand a node whose DOM element is an `iframe` whatever its role. That needs a new engine build and release (Rust 1.89 build, a pushed `agent-browser-<version>` tag, the manifest's new size and hash), which this step does not do.

**Found and fixed inside the rule:** Stripe moves the focus on to the next field once a field is complete. Arden's check that the text landed required the focus to still be on the typed field, so after the card number it reported "could not confirm" and stopped. Now, for card fields only, the focus may have moved on to another input of the same document, as long as the very field Arden checked (by node id) holds exactly what was typed (`browser-field-check.cjs` `typedIntoChecked`, `movesOn`). Passwords keep the strict check (test).

**Proof:** `docs/vault/stripe-fill-check.mjs` runs Arden's real tool host and checkout (6a checks, handover, its own clicks and typing, Pay) on Stripe's real frames in headless Chrome, standing in only for the agent's ref clicks: 12/12, each shape accepted by Stripe, each tab handed over and its read refused, no result with the number or the code. Screenshots after Pay (test card only, headless page, not the app pane since the app run cannot reach Pay): `.local/demos/vault/stripe/fill/stripe-{card,split,payment}.png`. The real-app run, `docs/vault/stripe-frame-check.mjs`: output in `.local/demos/vault/stripe/app/`.

### Browser engine 0.38.1-arden.4: Stripe works through the agent's own refs (2026-11-17)

- **The patch** (`apps/desktop/third_party/agent-browser/nested-frames.patch`, upstream `cli/src/native/snapshot.rs` at the pinned commit): Chromium reports an iframe marked `role="presentation"` or `role="none"` as `IframePresentational`; that role now gets a ref and is expanded like `Iframe` (`FRAME_ROLES`), through the same traversal with the same depth limit (8) and frame budget (32 attempts). New upstream-style test `presentational_frames_are_traversed_under_the_same_bounds`; upstream tests 1386 passed in the build.
- **What else it lets through, measured:** a page with 40 presentational frames, each holding a button and nested 10 deep: the old engine showed 2 refs; the new one 74 refs, 2,616 characters, 75 ms, and "[Frame coverage incomplete: 0 beyond depth 8, 24 beyond frame budget 32, 0 repeated, 16 inaccessible]". The budget holds; the agent sees more of such pages' frames, as it already did for unmarked ones.
- **Local build** (`node apps/desktop/scripts/release/browser-engine.mjs <folder>`, not published): size 14,072,496 bytes, SHA-256 `34957dcc4963dbc21c8c53b26ad9c56e0c04981cd24519d42314f0a85770650e`, patch SHA-256 `e9665ed2…`. `darwin-arm64.json` and the app's manifest still name arden.3 until it is published.
- **Real app with that engine** (temporary uncommitted manifest entry plus the binary in the dev cache, both removed afterwards): `stripe-frame-check.mjs` 22/22. All three shapes reached "accepted: Visa ending 4242" (Card Element, split: tokens; Payment Element: payment method) through the agent's own snapshot refs, each tab handed over, nothing the model read held the number or code. Pane pictures: `.local/demos/vault/stripe/app/stripe-{card,split,payment}.jpg`.
- **The screenshot hang** was the script's: a screenshot through the debugging port waits for a frame that a tab not on screen never paints. The script now takes the picture the app's own way (`browser.captureStill`). It also now reads the agent loop's request, not a later summary request of the app.
- Also with that engine: `card-live-check.mjs` 46/46, `card-read-check.mjs` 15/15, `wait-fn-check.mjs` 10/10, `key-e2e.mjs` 14/14, desktop tests 157.

### Seventh round, follow-up review (2026-11-17)

- **Closed, tested:** an agent-supplied `wait` or `find` value cannot become agent-browser's `wait --fn <js>`: the shipped binary takes `--fn=…` as selector text, and the script form is refused by Arden's policy ("Action 'waitforfunction' denied by policy"). Now permanent: `docs/vault/wait-fn-check.mjs` (10/10) and a unit guard that the policy stays default deny with no script action.
- **Steering by another tab.** A tab keeps a handle on the tab it opened (and the opened one on its opener), and a page from another site can navigate it between Arden's last check and a keystroke. Rule: Arden pays only in a tab no other site can steer. `vault_checkout` is refused before the handover while the tab's opener, or a tab it opened, is open on a site other than the shop (`browser-card-gate.cjs` `steeredByAnotherSite`); new agent-facing sentence: "A tab on another site opened this tab or was opened from it, and could send it elsewhere while Arden types, so nothing was typed. Open the checkout address in a new tab with browser_open, ask with vault_pay there, and pay in that tab." From the handover to the Pay click, a main-frame navigation of the tab (`did-start-navigation`, not same-document) stops the work before the next keystroke and before the click (`browser-card-fill.cjs` `watchLeaving`, checked right before `Input.insertText` and the Pay click). Proof of order: a test where the page starts to navigate right after the first field's text: the second field gets no keystroke and Pay is not clicked. Left: the moment between the browser starting a navigation and the main process hearing of it; the navigation must still commit after that, so the window is one event delivery.
- **Computer use and Arden's own window** (engine). Every driver call that names a window, read or act, now goes through one check (`computer/own-windows.ts` `windowCall`, used by `computer/driver.ts`): the window must be in the driver's `list_windows` for that pid and not in Arden's own (`ownPid`); an answer naming another pid or window than asked becomes an error with no content. New tool error sentences: "That window is not one of that app's windows. …" and "The driver answered for a different window than the one asked, so Arden dropped its answer. …". Tests with a fake driver: `test/own-windows.test.ts` (9).
- Runs: desktop tests 154, card tests 45; engine server 1235 (13 skipped); `card-live-check.mjs` 47/47 in a throwaway dev app.

### Seventh round, final review (2026-11-17)

- **Every result of `vault_checkout` says what is true.** Before the handover, each refusal says nothing was typed (the tab is still the agent's). After it, one place decides (`browser-card-fill.cjs` `afterHandover`): no character sent yet, "Arden typed nothing of the card, but the tab now belongs to the user: Arden cannot read or use it any more. Ask the user to finish the payment in that tab, or open the checkout address in a new tab and ask with vault_pay again." (new sentence); a character sent, "Arden started typing the card but could not confirm it. …". Tests per case.
- **A tab made from another one is created from it.** The pane's Duplicate tab now passes the tab it copies (`from_tab_ref`), and the main process creates the copy from it (`browser-ipc.cjs` open → `createTab({ openerTabId })` → `_registerTab`), so a copy of a handed-over tab is born handed over. No other way to derive a tab exists in the app (no reopen, restore or move); waking a tab keeps the tab. Test with the real `BrowserManager`.
- **The throwaway profile is protected too.** The desktop names its profile folder when it starts the engine (`daemon-environment.cjs`, `ARDEN_DESKTOP_PROFILE`), and the engine's one list of secret folders takes it (`fs/protected-paths.ts` `secretPaths`), so the protection follows the profile in use; the separate dev-build entry is gone.
- Runs: desktop tests 155 (card tests 46); engine local-paths, sandbox and permission tests 188; `card-live-check.mjs` 47/47.

## What the agent can reach (2026-11-17, before the seventh round)

Every channel from the agent to a tab or to the card, read from the code (app `apps/desktop/electron/…`, engine `apps/server-ts/src/…`), with why it cannot reach a tab handed over to the owner, or the card, once the seventh round's design is built. Line numbers are the code after that round. "Handed over" means: the tab's `cardShop` is set, its web contents is marked in the bridge, the agent's CDP connection and its agent-browser process are gone, all before the first character of the card is typed.

**Open, said plainly first: a command the owner allows to run with host access runs as the owner.** It is not sandboxed (`tools/shell-policy.ts:543`, "Full access to files, network and processes"). The agent-browser and bridge routes it used are closed (rows 7 to 9). What it can still do is what any program of the owner can: read Arden's own profile folder on disk (`~/Library/Application Support/Arden`, where Chromium keeps its HTTP cache; a shop whose form submits with GET puts the card into the address, and a cached page is stored under its address), and, if macOS has given Arden itself Screen Recording or Accessibility, capture the screen or read the window's accessibility tree while the owner's browser pane shows the form. Arden cannot keep a secret from a program running as the owner with the owner's permission. Not changed here; the owner decides whether host access stays available while a card is in use.

| # | Channel | Why it cannot reach a handed-over tab or the card |
|---|---|---|
| 1 | Every browser tool operation from the engine (`browser/bridge.ts:61` sends `browser_request`; the desktop's one entry is `browser-ipc.cjs:185`, which calls the tool host for all of them) | One default-deny check, `refuseHandedOver` (`browser-card-gate.cjs:32`), runs at the tool host's entry (`browser-tool-host.cjs:884`) before anything else: an operation that names a handed-over tab is refused unless it is `close`. It covers every operation that names a tab, today's and any added later, and `permission` (moved into the tool host, `browser-tool-host.cjs:887`). |
| 1a | The operations that go through agent-browser: `snapshot`, `act` (every action, the password fill), `upload`, `wait` (load, url, text, element, time), `target`, annotated `screenshot`, `open` in the tab, and the card checkout's own clicks before the handover | Besides row 1: no CDP connection exists for the tab and none can be made. Every connection is made in `issue` (`browser-cdp-bridge.cjs:103`; its one caller is `agent-browser-adapter.cjs:370`), which refuses a marked web contents at its start (`:105`) and again after it is set up (`:296-303`); marking (`handOver`, `:91`) closes every live connection for it at once. |
| 1b | The operations that do not use agent-browser: `tabs`, `close`, `screenshot` (`capturePage`), `pointer` (main's debugger), `target` (crop), `wait` for a download, `permission`, `site_secrets`, `card_frame` | Row 1 is their boundary. `tabs`: row 2. `close`: carries no address (`browser-tool-host.cjs:589`). `site_secrets` takes an origin, no tab. |
| 2 | Tab lists and the `tab` inside results (`tabs`, `open`, `act`, `upload`, the permission notes) | The tool host and the permission notes get the manager through `agentManager`, whose list shows a handed-over tab as "Payment tab at <shop>" with the shop's origin as its address, and no title, icon or permission request (`browser-card-gate.cjs:50`, `:69`). |
| 3 | A page the handed-over tab opens (popup, `window.open`, link to a new tab) | Born handed over: `_registerTab` copies the opener's `cardShop` (`browser-manager.cjs:330`), and `_bindGuest` marks every web contents bound to a handed-over tab (`browser-manager.cjs:384`), so no connection can be issued for it either. The handover happens before the first character, so a page opened during typing is born handed over. |
| 4 | A tab that sleeps and wakes (new web contents) | `_bindGuest` marks the new web contents too; `cardShop` lives on the tab. |
| 5 | Engine tools that touch cards: `vault_list`, `vault_pay`, `vault_checkout`, `vault_allow_payment_frame` (`tools/vault-cards.ts`, `tools/vault.ts`) | `vault_list` gets safe fields only; the broker may not read the cards document (`credential-vault-broker.cjs:5-9`). `vault_pay` raises the owner's card. `vault_checkout` returns one fixed sentence. `vault_allow_payment_frame` sends `card_frame` (row 1). No tool output carries the number or the code, and nothing compares them with any output (row 15). |
| 6 | Other engine tools: computer use, `browser_history_summary`, `web_fetch`, file tools | Computer use refuses Arden's own windows by process id and bundle (`computer/own-windows.ts:42`, `:54`). `browser_history_summary` reads other browsers' history only (`tools/browser-history.ts:23`). `web_fetch` runs in the engine, outside Arden's tabs. File tools in a sandboxed run cannot read the secret folders, which hold Arden's profile (`fs/protected-paths.ts:33-35`; the dev build's profile is added in this round). |
| 7 | Shell, sandboxed (with or without network) | Deny by default; no unix sockets and no localhost (`tools/shell-policy.ts:274-277`), so no agent-browser socket, stream port or bridge port; Arden's profile is hidden (`storage/local-paths.ts:206`). |
| 8 | Shell with host access: `agent-browser --session arden-<tabRef> snapshot` (the sixth review's item 2) | That session's process is ended with the CLI's own `close` (killed if it lingers) and confirmed gone, and its files in `~/.agent-browser` are removed, before the first character (`agent-browser-adapter.cjs:400`, called at `browser-secret-fill.cjs:331` right after the handover at `:329`). A new call with that session name starts a fresh process with no `--cdp` address of the tab; Arden never issues one again (row 1a). Live check: `card-live-check.mjs`. |
| 9 | Shell with host access: the old `--cdp ws://127.0.0.1:<port>/cdp/<token>` seen in process arguments | The token was single use (taken by the first connection), the socket is cut (`terminate`, `browser-cdp-bridge.cjs:154`; no message read after close, `:200`) and its server closed at the handover, so the port refuses; no other address for the tab exists on this Mac. Live check: connection refused. |
| 10 | agent-browser's stream server (a localhost WebSocket per session, port in `~/.agent-browser/<session>.stream`; it lists the tabs with titles and screencasts on connect, found in this round) | Ends with the session process (row 8). |
| 11 | Files on disk | `~/.agent-browser/<session>.target` (the tab's target id and last address) and `.config`, `.pid`, `.sock`, `.stream`, `.version`: removed at the handover. The vault file is encrypted. Arden's profile: row 7 for sandboxed commands; host access is the open item above. |
| 12 | Renderer IPC | The renderer is Arden's own window: it gets the real tab, its preview frames and stills (`src/hooks/useBrowserPreview.ts:58`, `src/features/browser/lib/paneStillCache.ts:12`) to draw the owner's pane, and sends none of them to the engine. Card IPC answers from the main window only and never with the number or code (`ipc-contract.cjs:182-188`). |
| 13 | Downloads | A download the shop's page starts in the handed-over tab is listed to the agent with its file name in `open` results of that chat, and the file lands in Downloads, which a sandboxed command can read. Its content is the shop's, as an email from the shop would be; Arden puts no card into it. Accepted. |
| 14 | Permission prompts | Hidden in the agent's view (row 2), and answering one is refused (row 1). |
| 15 | Matching the card against text the agent controls | None: the number scrub is deleted (the sixth review's item 1 was a guessing oracle). The code was never matched. The password scrub (passwords only) is unchanged. |
| 16 | Logs | Arden logs no card value; agent-browser runs without `--debug`; tool results the engine stores carry none (row 5). |
| 17 | Text the shop itself shows elsewhere (another tab on the shop, an account page, a receipt) | Not a channel to the handed-over tab: it is the shop's own output, and the shop has the card. With the number scrub gone, a shop page in another tab that printed the full number would be read like any page. Accepted, as the owner asked for no matching. |

## Not done, and why

- **A checkout that asks for anything after the card** (a bank's one-time code, a second form, a field shown only after the card) cannot be finished by Arden: the card tab takes no more typing. The agent stops and tells the user.
- **A security code that a shop displays as page text** cannot be hidden: field values are left out of reads, but text the shop writes into the page is shown (the number is still scrubbed there).
- **A page the shop's own script opens from the card tab** is a new tab without the card state (no gate, no scrub).
- History removal follows main-frame navigations only (`browser-secret-fill.cjs`, `watchHistory`); a frame's own navigations add no tracked entries. Left as is: frame entries are part of the main-frame entry that is removed.
- Nothing pushed or pinned (as asked); `just check` fails on its first step until the engine commits land on `main` and `just engine pin` runs.
- The real Touch ID prompt was not seen: it cannot be automated. The live check used the stand-in.
- The live check answered cards through the same calls the buttons make, not by clicking them; the chat cards are shown in the rig.
- Expiry lists (`select`) are not typed by the card fill; the agent selects them itself before the first card field (it knows the expiry).
- No real payment company's frame was tried (test mode on a real checkout is the research note's own "before shipping" step); only Stripe is on the built-in list.
- Truncated or heavily split spellings of the number on a page are not scrubbed (last guard, not the boundary).
- The ledger is in this worktree's `.local/ledgers/vault-step-4-cards`.

## What the owner must try by hand, once

On a Mac with Touch ID, in a dev build without `ARDEN_TOUCH_ID_STANDIN`: save the test card 4242 4242 4242 4242 (any future expiry, code 123), open a local test checkout (for example run `docs/vault/card-live-check.mjs`'s shop A by hand) and ask Arden to pay. Check that macOS shows "Arden is trying to pay $… at …" with the shop and amount, that Cancel leaves the card open with "Touch ID didn’t confirm", and that a fingerprint lets Arden fill the fields.
