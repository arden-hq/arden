# Vault step 4: Payment cards

Date: 2026-11-17. App branch `tim/vault` (this worktree). Engine branch `tim/vault` in `../engine-vault`, commits `e891616`, `6afead9`, `155268f` on top of `fa03c75`; engine head `155268f`. Draft: Paper file "Arden — Vault", light artboards 8N-0 (Cards section), FU-0 (add), HJ-0 (edit), 1U7-0 (save failed), 214-0 (delete confirm), 15T-0 (pay), 166-0 (the system's Touch ID dialog), 167-0 (settled line), 2AO-0 (unknown payment company).

The owner's words: "cards would be nice"; Stripe Link is out, "we're not in us/canada"; payment frames, "we need to fix that".

## How it works

1. The owner saves a card in Settings → Vault → Cards: Card number, Expires, Security code (with the eye), Name on card, Billing address (one of the saved contact details, or none). It is stored in the same encrypted vault file, in its own document (`vault-cards`) that the engine's broker may not read or write. The renderer and the engine get the safe fields only: brand, last 4, expiry, name on card, and the billing contact (the engine gets its name).
2. The agent calls `vault_list` (cards listed by id, "Visa ending 4242", expiry, name, billing name), then `vault_pay` with the card id, the amount and currency the page shows, the shop's origin, the tab and a reason. The engine checks the tab is on that shop and raises the card "Pay $84.20 at booking.com?" / "Visa ending 4242" / the reason, with "Pay with Touch ID" and "Deny". No approval mode, rule or helper answers it; with nobody there it waits in the chat; a read-only run is refused.
3. "Pay with Touch ID" asks the Electron main process (`vault:payWithCard`, main window only). The main process checks the card, that the tab is still on the shop, prompts Touch ID with "pay $84.20 at booking.com" (macOS shows "Arden is trying to pay $84.20 at booking.com."), checks the tab again, and only then opens the approval: that card, that tab, 10 minutes, ended at once when the tab leaves the shop's address. Then the card answers the engine. If Touch ID did not confirm, the card stays with a line saying so. If this Mac cannot prompt for Touch ID, the card says "This Mac can’t ask for Touch ID, so Arden can’t use saved cards." and offers only "Deny".
4. The agent fills with `browser_act` action fill, a node ref and `card: {id, field}` (number, expiry, security_code, name), never a value. The main process types it (`browser-card-fill.cjs`) under the rule below, and marks the tab as for passwords.
5. A frame from an address Arden does not know is refused with its address; the agent asks with `vault_allow_payment_frame`; the card "Give your card to pay.example.com?" ("booking.com uses it to take payments." / "Arden does not know this payment company.") has "Allow once" and "Deny". Allow once adds that frame address to the open approval only (`vault:allowCardFrame`; refused when no payment is open on that tab).
6. Once the card is answered, it settles to one line: "Approved $84.20 at booking.com with Visa ending 4242", or "Pay $84.20 at booking.com, denied".

### The fill rule (VAULT_RESEARCH 6a)

Arden types one card field only when all hold, checked in the main process at each fill:

- an approval for this card is open on this tab (Touch ID, under 10 minutes, tab never left the shop) and the snapshot's profile, origin and revision still match;
- the page is the approved shop (read in a private script world, and from the browser);
- the focused field is an `input` (text, tel, number or password type, not disabled or read-only) that says it is the card field named: `autocomplete` cc-number / cc-exp / cc-exp-month / cc-exp-year / cc-csc / cc-name, or a well-known name or id (cardnumber, cvc, exp-date, …);
- when the focus is in a frame: the frame is https (or plain http on this Mac, as browsers treat it), its `location.ancestorOrigins` is exactly the shop (directly in the shop's page), its own focus is not another frame (one level too deep), and its origin is on the built-in list or allowed once by the owner;
- number, expiry and security code go to one place: the shop's page or frames of one address (fixed by the first of them, before it is typed); the name on the card may go anywhere allowed;
- right before typing, the same check runs again in the same place (the page may have moved focus or sent the frame elsewhere).

The checks run in a private script world (`Page.createIsolatedWorld`) of the shop's page and of the frame; a frame from another site is reached through its own debugging session, attached once and kept (detaching it dropped the browser daemon's view of the frame, found in the live check). The expiry takes the field's shape: one field "08/28", "08 / 28" when its placeholder spaces the slash, "08/2028" when it asks for YYYY; a month field "08"; a year field "28", or "2028" when it holds 4 digits. Expiry lists (`select`) are not typed: the agent is told to choose them before the first card field. Passwords are unchanged: the password fill still refuses every frame.

Built-in payment company list: `https://js.stripe.com` only. Source: Stripe's own loader `@stripe/stripe-js` 7.10.0 loads from that origin and recognises its card frames by it (bundled in `~/src/refs/codex-desktop-26.1013/app/webview/assets/pure-*.js`). No other host could be confirmed from local code, so the "Give your card to …?" card covers the rest.

### After a card field is typed

- No screenshot of the tab until the page loads again (as for passwords).
- No other typing or selecting on that page, and key presses only of keys that type nothing (Enter, Tab, Escape, Backspace, Delete, arrows, Home, End, Page Up/Down). The agent is told to fill every other field first.
- The scrub, for every tool result of that tab: the number in every spelling: its digits in order with up to three non-letter, non-digit characters between any two (no spaces, groups of four, Amex 4-6-5, Diners 4-6-4, dashes, dots, non-breaking and thin spaces).
- **The security code rule (decided):** the code is scrubbed where it stands alone, with no letter or digit right before or after it, so "CVC 737." and a field value "737" are hidden while an id like "snap-737fb9…" or a total "$1737" is left whole. It is only 3 or 4 digits, so a scrub could be a guessing oracle if the agent could put numbers of its choosing on the page; once a card field is typed Arden refuses all typing, selecting and character keys on that page, so the page shows only what the shop shows. What stays: a number on the shop's own page equal to the code is hidden too, and "CVC737" (letter touching) is not hidden.

## The security boundary for cards

- **The boundary:** the card number and security code never leave the Electron main process except as keystrokes into the field the fill rule allows, on the shop the owner approved with Touch ID, for 10 minutes or until the tab leaves the shop. The engine, the model and the renderer never receive them: no broker operation or IPC answer carries them (tested), and the engine's list decoder refuses a card with any extra field.
- **Not the boundary, a last guard:** the scrub of tool results. A page can show the number in a form the pattern does not match (a truncated prefix, digits split by more than three characters).
- **What Arden cannot check:** the amount. The amount and shop on the pay card and in the Touch ID prompt come from the agent; Arden checks the shop's address against the tab, but cannot check the amount against the page or what the shop then charges. The settled line therefore says "Approved $84.20 …", not "Paid" (the draft 167-0 said "Paid"; Arden cannot see whether the shop charged the card).
- **As for any online purchase,** the approved shop's page gets the real card, and so does a payment frame the owner allows once.
- **Remaining window:** the field is checked again right before typing, but one debugger round trip still separates that check from the keystrokes.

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

`ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336` (from `apps/desktop`, stopped afterwards), then `node docs/vault/card-live-check.mjs 9336 .local/demos/vault/live-step4`. A scripted local model drives a real run: it lists the Vault, pays at three local test shops and fills by card id. Last run (after the review fixes): 20/20.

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

`docs/vault/card-edges.mjs`, extended to the pay card (plain, after a cancelled Touch ID, without Touch ID, docked) and the frame card (plain, refused): 30 rows, all pass. Title, sentence and refusal line start at x 336 (16 docked); the last button sits 16px from the card's end and 16px from its bottom, light and dark. Numbers: `.local/demos/vault/card-edges-step4.json`.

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
- The security code scrub rule above.
- A card fill needs no browser card of its own beyond the normal fill approval (the pay card is the person's approval; the main process types nothing without it).
- The settled line says "Approved …", not the draft's "Paid …".

## Commands run

App (each part of `just check` but the pin step): `node tooling/main-process-deps.mjs`, `bun run check:recipes`, `bun run --cwd apps/desktop typecheck`, `bun run --cwd apps/desktop test` (135 pass, 0 fail), `bun run --cwd landing typecheck`, `css:tokens`, `css:rows`, `check:ios`, `css:spin`, `css:loops`, `css:layers`, `check:compiler`, `lint`, `format:check`, `knip`, `depcruise`, `npx tsc -p apps/desktop/electron/tsconfig.json --noEmit`: all ok.

Engine: `typecheck:libs`, `typecheck:server`, `lint`, `format:check`, `knip`, `check:tells`, `check:decision-words`, `test:libs` (std 42), `test:server` (1223 passed, 13 skipped): all ok; `just build` so the dev app ran this engine.

## Screenshots

`.local/demos/vault/shots-step4/` (48 files, light and dark): c01 rows, c02 row hover, c03 empty, c04 loading, c05 could not read, c06 add, c06a billing menu, c06b filled with the code shown, c06c refused fields, c06d already saved, c06e save failed, c06f after add, c07 edit, c07b after edit, c07c edit save failed, c08 delete confirm, c10 pay, c10b Touch ID cancelled, c10c tab left the shop, c10d docked, c11 no Touch ID, c12 frame card, c12b frame refused, c13 settled lines. Rig: `.local/demos/vault/main.tsx`, `capture-step4.mjs`. Live output: `.local/demos/vault/live-step4/`.

## Not done, and why

- Nothing pushed or pinned (as asked); `just check` fails on its first step until the engine commits land on `main` and `just engine pin` runs.
- The real Touch ID prompt was not seen: it cannot be automated. The live check used the stand-in.
- The live check answered cards through the same calls the buttons make, not by clicking them; the chat cards are shown in the rig.
- Expiry lists (`select`) are not typed by the card fill; the agent selects them itself before the first card field (it knows the expiry).
- No real payment company's frame was tried (test mode on a real checkout is the research note's own "before shipping" step); only Stripe is on the built-in list.
- Truncated or heavily split spellings of the number on a page are not scrubbed (last guard, not the boundary).
- The ledger is in this worktree's `.local/ledgers/vault-step-4-cards`.

## What the owner must try by hand, once

On a Mac with Touch ID, in a dev build without `ARDEN_TOUCH_ID_STANDIN`: save the test card 4242 4242 4242 4242 (any future expiry, code 123), open a local test checkout (for example run `docs/vault/card-live-check.mjs`'s shop A by hand) and ask Arden to pay. Check that macOS shows "Arden is trying to pay $… at …" with the shop and amount, that Cancel leaves the card open with "Touch ID didn’t confirm", and that a fingerprint lets Arden fill the fields.
