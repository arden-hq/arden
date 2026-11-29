# Vaults in personal agents: what Arden could add

Date: 2026-11-16. Question: what do other agents' vaults do, and what could Arden add?

Products read: Grok Bot, Muse, Claude desktop, Codex. All from local copies. No web search.

Tags: **[code]** seen in local code or app text. **[inferred]** my conclusion.

## Answer

A vault is a store of the user's secrets that the agent can use without reading them. All four products follow one rule: the model sees a name, the app puts the value in at the last step.

Arden already has the storage half and saved site passwords. The current design, the review against the other products, and the list of what Arden must build are in "Decisions", "Design review" and "What Arden needs to build" below. Older sections are kept as the research record; where they disagree with those three, those three win.

| Product | What it stores | How the agent uses it |
|---|---|---|
| Grok Bot | Logins, cards, contacts; 1Password | Not found locally |
| Muse | Saved logins, API keys, one-time codes | Filled into the field; the agent never sees it |
| Claude | API credentials bound to hosts; password manager link | Added to the request on allowed hosts only |
| Codex | Named secrets, encrypted on disk | Own sign-ins only; no agent use found |

## What Arden has today

- **[code]** A host vault. The Electron main process keeps secrets; the server asks for them over a broker (`engine/apps/server-ts/src/daemon-credential-vault.ts`). It holds MCP OAuth tokens, MCP transport secrets and generic "secure documents".
- **[code]** Saved site passwords exist already (found 2026-11-16, corrects my first version). The agent asks in chat with a masked card (`app/apps/desktop/src/features/chat/components/SiteSecretCard.tsx`); Arden types the password only on that site and never shows it to the agent. Settings → Permissions lists them with Delete (`SiteSecretsSection.tsx`).
- **[code]** Missing: API keys for commands and web requests, and adding a secret from Settings.
- **[code]** Permissions and approvals exist for files, commands and the browser (`engine/README.md`). A vault can reuse them.

## Grok Bot (0.79.2)

Source: `~/src/ntrp/.local/demos/grok-bot-analysis-0.79.2`.

- **[code]** Three item kinds: login, card, contact.
  - Login: title, username, password, notes, list of sites.
  - Card: brand, last 4 digits, expiry, holder name, nickname, billing address. Lists return only these safe fields.
  - Contact: address, email, phones, "default shipping" flag.
- **[code]** Items can belong to one bot. A team bot has its own Vault page.
- **[code]** The vault is on xAI's server, not on the Mac.
- **[code]** Inline form in chat: the agent asks for values, the user fills a form, with a "save to vault" option. Saved answers are keyed by site and reused.
- **[code]** 1Password connection with per-item site rules and a one-time-code flag.
- **[code]** Flags, all off by default: vault, cards, Chrome import, read a card from a photo.
- **[code]** A payment refers to a card by id or to a wallet, never by card number.
- **Not found:** how the agent fills a login or card into a page. Probably server-side. **[inferred]**

## Muse (Meta, Mac app)

Source: text inside `/Applications/Muse.app/Contents/MacOS/Muse`.

- **[code]** When the agent controls a Mac app, Muse refuses to type into a password field. The agent is told: "That is a password field. Don't type the secret", ask the person, "or use a saved credential, which is filled without the agent ever seeing it."
- **[code]** A credential service on Meta's server: register, list, query, capture, and a catalog with details, update and delete.
- **[code]** Capture from an "external provider" (request, then fulfill). Probably a password manager; 1Password is announced for Muse. **[inferred]**
- **[code]** Credential types: username and password, API key, one-time code (2FA, TOTP).
- **[code]** File tools reject credential files: keychains, `~/.ssh`, `~/.gnupg`, `~/.aws`, password stores.
- **[code]** After you connect a financial or email service, Muse offers to create a passkey.
- **[code]** "Card checkout" in the app is for age verification at sign-up, not for agent purchases.
- **Not found:** a vault settings page, saved cards, or addresses.

## Claude desktop (2.42304)

Source: interface text in `~/src/refs/claude-desktop-2.42304/pretty`.

- **[code]** "Credential vaults" belong to Claude agents, next to environments, memory, files and skills.
- **[code]** Each credential has allowed hosts. "Claude will be able to reach {hosts} with this credential." There is also a list of hosts Claude can reach with no credential.
- **[code]** "Allow + inject": the value is added to the request as a header (for example `Bearer ***`). Any Authorization header the agent sent is removed first. So the agent never holds the value.
- **[code]** Password manager link: "Connect {partner} so Claude can request credentials while working. You approve each request in {partner}, and Claude never sees your passwords."
- **[code]** In-chat state: "Claude needs credentials to continue".
- **[code]** Management: test before saving ("Check the credential works before saving"), rotate in place ("Rules now use the new secret"), show a new secret once, add missing hosts to a credential.
- **[code]** Layers: credentials from the org, the workspace and the channel are all available together.
- **[code]** "Create an account for Claude, enter Claude's credentials, and choose where they apply": the agent gets its own account, not yours.
- **[code]** Browser guidance tells users to avoid financial transactions and password management. No saved cards for the agent.
- **[code]** Uploaded logs are scrubbed for known secret patterns.

## Codex (open source, `~/src/refs/codex/codex-rs`)

- **[code]** A `secrets` crate: named secrets (`GITHUB_TOKEN` style), scoped global or per repo.
- **[code]** Stored in an encrypted file (`local.age`). The passphrase is in the OS keychain.
- **[code]** Used for Codex's own login and MCP sign-ins. I found no code that gives a stored secret to the agent.
- **[code]** `redact_secrets`: commands shown in the transcript are scrubbed by pattern (OpenAI keys, AWS key ids, Bearer tokens, `password=` style pairs).
- Codex desktop: two files mention secrets; I did not read them.

## Decisions (owner, 2026-11-16)

- Vault is its own Settings page. All passwords live there, including keys that only Arden uses (model servers).
- Cards are in. A card needs Touch ID every time Arden uses it.
- No inline Edit or Delete on rows. A row click opens the item.
- Owner, 2026-11-17: contact details are in ("yes"). The Vault has four sections: Passwords, Keys, Cards, Contact details. One contact item holds name, email, phone and address. Owner, 2026-11-17: "address is not quite in international form", so the address is six fields: Address line 1, Address line 2, City, Postal code, State or region, Country. The agent can read contact details, and they need no Touch ID. Reason: checkout and sign-up forms need them, and Grok Bot's vault has the same three types (login, card, contact).
- Owner, 2026-11-17: "why useone can't add a password manually tho?" The Passwords section now has an "Add a password" row and a dialog with Site and Password (screen 22). Before, a password could only be saved from the chat card.
- Owner, 2026-11-17: "need to add this 'show password' eye icon". Every field where a secret is typed has an eye at its end (add key, add password, card security code, the missing-key chat card). The eye shows only what was just typed. Changed in step 1 after review: edit dialogs have the eye too, because their password field starts empty and only holds newly typed text, so it cannot show a saved secret. The eye is built into the app's shared input, so every password, key and token field in the app has it.
- Owner, 2026-11-18: "i can't see keys. i want to have an ability to get them manually from the vault". This replaces "the eye can never show a saved secret" for the owner: in a key's or a password's edit dialog, the eye on the empty field asks for Touch ID every time and then shows the saved value, focused, selected for copying and read-only, until the eye is pressed again or the dialog closes (read-only so a stray keystroke cannot replace the key; found in review). The value goes from the main process to the main window only (`vault:showSaved`, vault-host.cjs); the engine's broker has no such operation, so the agent still never sees it. A Mac with no Touch ID set up cannot show it (the same rule as paying with a card). Cards are not included: a card's number and security code are still never shown. Checked with `docs/vault/show-saved-live-check.mjs` and `tests/vaultShowSaved.test.ts`.
- Owner, 2026-11-18: "weird (bad) header alignment" on a key's dialog. Cause: the dialog title stood on the dialog's text line (29 px from the edge) and small fields put their label and text 4 px left of it. Now every labelled field in a dialog starts on the title's line (one rule in `design/foundation.css`; a page inside a dialog, Settings, keeps its own line). The first Space dialog had its own hand-set padding (fields at 33 px); it now uses the shared dialog body and footer.
- Owner, 2026-11-17: saved passwords get a user name ("Yes, add it"). The add and edit password dialogs have a User name field, and the Vault row shows the user name under the site. The user name is not secret, so the agent can read it. Today a saved password holds only the site and the password, so the stored item and the chat password card need the new field when this is built.
- Decided by the agent on 2026-11-17, after the owner said he does not want open "not decided" lists. Each can be changed later:
  - (Replaced on 2026-11-17, see the next line.) ~~A key is used in web requests only at first.~~
  - Keys work in commands too, the way a `.env` value does. The agent's environment holds a fake value. Arden swaps in the real key as the request leaves, and only for the addresses in "Send only to". Owner, 2026-11-17: "why we have 'send only to' if agent can use this key locally as something from .env?" and, on the agent never seeing the real key, "well no shit. why do you think we build VAULT???". So this is a requirement, not a choice.
  - "Send only to" takes several addresses, and a local address such as `localhost:11434` is allowed. Owner, 2026-11-17: "why only one?"
  - The variable name for commands is made from the key's name ("Todoist" becomes `TODOIST_API_KEY`). Arden tells the agent the name. There is no extra field for it. This one is the agent's choice and can be changed.
  - Cards stay stored on the Mac, with an approval card and Touch ID for every purchase. Reason: one-time cards through Link do not work outside the US and Canada.
  - "Always allow" on the key card means that key on that site, and nothing wider.
  - Reading from 1Password is left out. Reason: the owner asked for the essentials only.
- Checked on 2026-11-17 in `browser-secret-fill.cjs` on `main` (seen in code): after Arden types a saved secret into a tab, every later tool result for that tab has the value replaced with "[saved secret]", and Arden refuses a screenshot of that page until it loads again. So the agent does not get a typed password back from the page. One gap for cards: the replacement matches the exact text, and many shops reformat a card number with spaces. When cards are built, the scrub must also match the number with and without spaces.
- The key field that names the service address is labelled "Send only to" (was "Use only on"). Owner, 2026-11-17: "what's 'use key only on'? it's API KEY". The field stays: it stops a tricked agent from sending the key to another site.
- **Step 1 is built** (2026-11-17, branch `tim/vault`): the Vault page, passwords with a user name, add, edit and delete, and the eye. Details and proof are in `STEP_1_REPORT.md`. Checked in the real app with a throwaway data folder (`live-check.mjs`, run against `bun run dev --ephemeral --remote-debugging-port=9333`).
- **Step 3 is built** (2026-11-17, branch `tim/vault`): contact details as the fourth section (one item: Name, Email, Phone and the six address fields; only Name required), add, edit and delete, and the agent reads them in full through `vault_list`. Details and proof are in `STEP_3_REPORT.md` (`contact-live-check.mjs`, run against `bun run dev --ephemeral --remote-debugging-port=9335`).
- **Step 4 is built** (2026-11-17, branch `tim/vault`): payment cards, the pay card with Touch ID in the main process, and the payment-frame rule of 6a. Details, the stated boundary and the decisions made are in `STEP_4_REPORT.md` (`card-live-check.mjs`, run against `bun run dev --ephemeral --remote-debugging-port=9336`).
  - One site has one saved password for now. A second "Add" for the same site is refused, so nothing is replaced by accident. Several accounts per site need an engine change, because the agent names a secret by site and name.
  - Left for the engine change in step 2: the agent reads the user name; the password card's button says "Save password" instead of "Save"; several accounts per site.
- Left out for now: authenticator codes, passport and ID numbers, secure notes, bank accounts.
- Draft: Paper file "Arden — Vault", https://app.paper.design/file/01M7JKMF1NFR23QD96M0PQJCDW (pages "Light" and "Dark", 30 screens each; card dialogs have a billing address since the review; 18 to 21 are the chat cards for using a key, a missing key, saving, and save failed; 22 to 30 are add a password, the eye in its shown state, the chat password card with a user name, and save failed and delete confirm for passwords, cards and contact details). Keys have plain names ("Todoist"), not env-style names. Owner, 2026-11-17: "who using FOOBAR_API_KEY for websites. it's possible ofc, just weird". An older file with the same name is archived.

## Design review (2026-11-17)

The whole design was compared with Grok Bot, Muse, Claude and Codex, from local code. Tags: **[code]** seen in code, **[inferred]** my conclusion.

### Where the design matches the others

- The agent sees names and safe details only. It never sees a value. All four do this **[code]**.
- Keys: the command gets a fake value, and the real key is swapped in on the way out, only for listed addresses. Claude and Codex do this **[code]**.
- Passwords: typed only on the saved site, never shown to the agent. Arden already does this **[code]**.
- Item kinds: login, card, contact. Same as Grok Bot **[code]**.

### Issues found and fixed in the draft

1. A card had no billing address. Shops ask for one, and Grok Bot's card has it **[code]**. The card dialogs now have "Billing address", picked from Contact details.
2. The chat cards that ask for a key or password said "Deny". The app's existing password card says "Save" and "Not now" **[code]**. They now say "Not now".
3. The "use a key" card showed one web request. Keys now work in commands, so Arden approves the key, not one request. The card now says where the key can go.
4. "Always allow" on that card now means: the agent may use this key without asking, in this Space. The addresses are fixed on the key, so the approval cannot widen them.
5. These notes said an unanswered approval expires. In the engine it waits in the chat and closes when its task ends **[code]**. The design now says "waits".

### Different from the others on purpose

- **The real card is stored and typed into the page.** The others use one-time cards, which do not work outside the US and Canada.
- **A password matches one exact site.** Grok Bot allows a list of sites and a wider domain match, and needs a "lookalike site" warning for that **[code]**. With one exact site there is nothing to widen, so no warning is needed.
- **The security code is stored**, encrypted, so a purchase needs only Touch ID. Whether Grok Bot stores it was not found in its code.
- **No authenticator codes and no 1Password.** The owner asked for the essentials.

### Weak points that stay

- **Card fields inside payment frames.** Solved in the design on 2026-11-17, see "Payment frames: the fix" below. Owner: "we need to fix that".
- **The shop page gets the real card**, as in any online purchase. A fake page that the owner approves gets it too. The shop's address on the approval card is the only guard.
- **A listed service can hand a key back.** The guarantee for keys is that the real key is only ever sent to the addresses the owner listed on it. The proxy also swaps the key back to its stand-in in a listed service's answer and refuses answers it cannot read (compressed, encoded in transfer, sent in parts), but that is a best-effort last guard: a listed service that returns the key to its caller in an encoded form (base64, a JSON escape) would reveal it to the command and so to the agent. Decided 2026-11-17 after two review rounds found ways around the answer scrub.
- **A local address gets the key, whoever listens there.** A key whose address is on this Mac (for example `localhost:11434`) goes to whatever program is listening on that address. A command the owner allowed to run with host access could start its own listener there while the real service is not running, and receive the key. A sandboxed command cannot: the sandbox refuses to bind a port. The key cards already say "Any program on this Mac that listens on localhost:11434 can receive it." Accepted on 2026-11-17 after the third security review.
- **Cards: Arden cannot confirm a payment** (fifth security review, 2026-11-17). Once Arden types any character of a card in a tab, that tab belongs to the owner for the rest of its life: the agent can only close it, and sees it only as a payment tab and its shop's site. So Arden cannot read the result of a payment; the agent asks the owner whether it went through and what the shop asks for (a code from the bank, a second form). Owner: "the agent must never see it".
- **Cards: disconnect, not refuse** (seventh round, 2026-11-17, after six security reviews). The tab is handed over to the owner before the first character of the card is typed: the agent's connection to it and the agent-browser process that drives it are ended, and no connection can be made for that tab again, or for a page it opens. Arden types the card and clicks Pay through its own debugger in the main process. Nothing compares the card with text any more (the number scrub is gone: it was a guessing oracle). A checkout that asks for anything after the card (a bank's one-time code, a second form) cannot be finished by Arden; the agent asks the user. Text the shop itself shows elsewhere (another of its pages, a receipt) is the shop's. A command the owner allows to run with host access runs as the owner and is not held by this boundary. See `STEP_4_REPORT.md`, "Seventh round".

## What Arden needs to build (2026-11-17)

Read from `main` of both repos. App paths are under `app/apps/desktop/`. Engine paths are under `engine/apps/server-ts/src/`.

### 1. Storage (app)

- **Today** **[code]**: one encrypted file, `userData/auth/credentials.bin`, protected by the Mac's own key store (`electron/credential-vault.cjs`). A saved password is `{origin, name, value, savedAt}`, with at most 64 entries (`electron/site-secrets.cjs`). The engine cannot read saved passwords (`electron/credential-vault-broker.cjs:160`).
- **Needed**:
  - A user name on saved passwords.
  - New kinds: key (name, value, addresses), card (number, expiry, security code, name on card, billing address), contact details.
  - A "list" operation that returns safe fields only. None exists today, so model server keys cannot be listed either.
  - The same rule as today for all kinds: the engine never reads a value.

### 2. Vault page (app)

- A new Settings tab: `SETTINGS_TABS` in `src/features/settings/components/settingsTabs.ts`, the tab id in `engine/libs/protocol/src/common/navigation.ts`, and `src/lib/navigation/appDestination.ts`.
- "Saved site passwords" moves out of the Permissions tab (`PermissionsTab.tsx:192`).
- New parts: the dialogs, the delete confirm, and the eye control (none exists today).

### 3. Passwords (the smallest step)

- Add the user name to the store, to the agent's `browser_ask_secret` tool (`tools/browser-ask-secret.ts`) and to the chat card (`SiteSecretCard.tsx`).
- Add "Add a password" from the Vault page. Everything else exists.

### 4. Keys (the largest step)

- **A local proxy. None exists today** **[code]**. It must:
  - make its own certificate and tell commands to trust it (`SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`), as Codex does **[code]**;
  - open only the connections that go to an address listed on a key, and pass all others through untouched, so they only ever carry the fake value;
  - swap the fake value for the real key in request headers;
  - stop the command if it cannot do the swap, instead of letting the real key out some other way.
- **The fake value**: random, the same shape as a real key, and never built from the real one **[code, Codex]**.
- **The shell tool** (`tools/exec-command.ts`): its environment is a short allowed list, not the owner's whole environment **[code]**. A hook for extra values per run exists and is unused (`shell-policy.ts:374-403`). The fake values and the proxy settings go in there. The sandbox blocks local addresses today (`shell-policy.ts:273-278`), so the proxy's port must be allowed.
- **Agent tools** (new): list the vault (names, kinds, addresses, user names), and ask for a missing key.
- **Chat cards** (new kinds): "use a key" and "key is missing". Card kinds are listed in `engine/libs/protocol/src/tools/display.ts` and drawn in `ApprovalBanner.tsx`. "Always allow" needs a new rule subject in `persistence/permissions/rules.ts`.
- **Scrub**: replace any vault value that shows up in shell output. The shell output is not scrubbed today **[code]**.
- `web_fetch` can only read public pages and has fixed headers **[code]**. It does not need keys for the first version.

### 5. Contact details

- One agent tool that returns them as plain text. They are not secret.
- The agent types them into forms with the browser tool it already has. No browser work is needed.

### 6. Cards (build last)

- **Touch ID**: no code in the app today **[code]**. The installed Electron (43.8.3) has `systemPreferences.promptTouchID` **[code]**.
- **Guarded fill for card fields**: today it types only into a password field (`electron/browser-secret-fill.cjs:21-27`). It must also recognise card number, expiry, security code and name fields.
- **Payment frames**: build the rule in "Payment frames: the fix" below.
- **Scrub the card number** with and without spaces, and refuse screenshots after typing, as for passwords.
- **A "pay" card** in chat (new kind) with the amount and the shop's address, then Touch ID in the app before the fill.

### 6a. Payment frames: the fix (2026-11-17)

**The problem.** Many shops show the card fields in a frame that comes from their payment company (Stripe, Adyen and others). Arden's guarded fill looks only at the shop's own page. There it sees "the focus is on a frame" and refuses (`electron/browser-secret-fill.cjs:19`, `:147`).

**Tested, not assumed.** A local test with Chrome and the same debugging commands Arden uses (script: `frame-fill-proof.mjs` next to this file, run with `node`; a shop page on one site, a card field in a frame from another site). Results:

- The frame is its own debugging target, so the app can talk to it directly.
- The shop's page sees only "focus is on a frame" and cannot read inside the frame.
- Inside the frame, the app can read three facts: the frame's own address, that the focused field is a card number field (`autocomplete="cc-number"`), and the address of the shop page around it.
- Typing into the field works.
- After typing, the shop's page still cannot read the number. Only the payment company's frame has it.

Electron's debugger can address a frame the same way (`sendCommand(method, params, sessionId)`, Electron 43.8.3) **[code]**, and Arden's browser bridge already tracks frame targets (`electron/browser-cdp-bridge.cjs:140-157`) **[code]**.

**How Chrome does it** **[Chromium docs]**: its own card autofill fills a field in a frame only when that frame has the same address as the field the person clicked, with one opt-in exception for shops. So "fill inside the payment company's frame, and nowhere else" is the accepted rule.

**The rule for Arden.** When the focus is on a frame, Arden looks inside that frame and types the card only if all of these are true:

1. The page around it is the shop the owner approved on the "pay" card.
2. The frame is served over https and sits directly in the shop's page, not inside another frame.
3. The focused field says it is a card field (`cc-number`, `cc-exp`, `cc-csc` or `cc-name`).
4. The frame comes from a payment company on Arden's built-in list. If it does not, Arden asks once: "Give your card to pay.example.com?" (screen 31 in the draft). Reason: a shop page can also hold frames from advertisers, and a fake card field there must not get the card.
5. The number and the security code go to one place: the shop's page, or frames from one address. The expiry and the name on the card go to that place or to the approved shop's own page, never to a frame of another address (changed 2026-11-17: Cybersource Microform puts number and code in its frames and leaves the expiry on the shop's page; the expiry is not secret, the agent reads it in `vault_list`).

Passwords do not change. Arden still never types a password into a frame.

**Build notes.**
- Run the field check in a private script world inside the frame, so the page cannot fake the answer.
- Scrubbing and the screenshot refusal apply as for passwords.
- Test on real checkouts in the payment companies' test mode before shipping.

Sources: https://chromium.googlesource.com/chromium/src.git/+/lkgr/docs/security/autofill-across-iframes.md · https://developer.chrome.com/blog/shared-autofill

### 7. Agent behaviour

- **One rule in the base prompt** (`prompts/authored/chat/base.md`): never ask for a secret in the chat, never print one, use the vault tools, and name items by their name. Today this rule exists only in one tool's description and in onboarding **[code]**.
- **In the tool descriptions**: list first; ask only for a missing item, with a reason.
- **Two small guards taken from Claude** **[code]**: refuse a reason that looks like a secret, and limit how often the agent may ask (Claude allows 5 in 5 minutes).
- **Helper agents** get the parent's tools and environment **[code]**, so they get the same fake values and the same approvals. Nothing extra is needed.
- **When nobody is there**: the card waits in the chat **[code]**. A purchase always needs a person, because of Touch ID.

### 8. Order

1. Vault page, and passwords with a user name. Small, and builds on what exists.
2. Keys. The proxy is most of the work.
3. Contact details. Small.
4. Cards. Last, because of payment frames.

Add and edit in other products:
- **[code]** Grok Bot: a row click opens the item. Add and edit share one dialog. When you edit a card, the number is fixed (shown as brand and last 4); you can change the holder name, expiry, nickname and billing address. Remove is inside the dialog.
- **[code]** Claude: editing keeps the stored secret ("The stored secret stays as is"). Replacing it is a separate "rotate" action.
- Muse: no vault page found locally.

## Other payment companies (2026-11-17, from public SDK code and docs, not tried)

None of these addresses is on the built-in list: none was tried, and for Adyen, PayPal, Square and Mollie the `autocomplete` values inside the frame were not confirmed. No public demo without an account was found for any of them; a real trial needs a sandbox key from the owner.

- **Fits after the owner's one-time "Give your card to …?"** (one frame per field or one frame for all, placed directly in the shop's page, https):
  - Adyen: `checkoutshopper-live.adyen.com` (and `-live-us`, `-live-au`, `-live-in`, `-live-nea`), test `checkoutshopper-test.adyen.com` [code: adyen-web 6.48.1].
  - Braintree: `assets.braintreegateway.com`; its inputs carry cc-name, cc-number, cc-exp, cc-csc [code].
  - PayPal card fields: `www.paypal.com/smart/card-field`, sandbox `www.sandbox.paypal.com` [code]. The same host serves PayPal's login.
  - Checkout.com Frames: `js.checkout.com/framesv2/` [code].
  - Square: `web.squarecdn.com`, sandbox `sandbox.web.squarecdn.com` [docs + code].
  - Worldpay Access Checkout: `access.worldpay.com`, sandbox `try.access.worldpay.com`; cc-number, cc-exp, cc-csc set [code].
  - Mollie: `js.mollie.com` [code].
  - Authorize.net AcceptUI: `jstest.authorize.net/v3/acceptMain` [code].
  - Shopify Payments: `checkout.pci.shopifyinc.com` [unverified].
- **Card fields on the shop's own page** (no frame, already supported): Authorize.net Accept.js.
- **Cybersource Microform** (`flex.cybersource.com`, `testflex.cybersource.com`): number and code in its frames, the expiry on the shop's page [code]. Fits since the 6a rule change of 2026-11-17 (`card-live-check.mjs` has a local shop of this shape).
- **Unknown:** Paddle (`buy.paddle.com`: the whole checkout in one frame; the card fields may sit in a frame inside it, which the rule refuses); Checkout.com Flow (markup not found).
- **Not card forms:** Amazon Pay, Apple Pay, Google Pay (a wallet button or sheet). 3-D Secure is the bank's page, with a code or an app approval; the owner finishes it in the handed-over tab.

## How the agent uses a secret in each product (researched 2026-11-16)

Sources: local code and app text for all four; Claude's public docs page on vaults for two points. The agent prompts and tool lists of Grok Bot and Muse are on their servers, so some steps are inferred and marked.

### Keys in commands and requests

- **Claude** **[docs, code]**: the shell gets a placeholder, not the key. A proxy outside the sandbox swaps in the real value on the way out, only for requests to the credential's allowed hosts. "The agent never sees the secret value." Kinds: bearer, basic, custom header, body field, AWS signing, OAuth. Any Authorization header the agent set itself is removed first.
- **Codex** **[code, docs]**: same idea behind a flag (`credential_masking`). Commands get dummy credentials; the network proxy substitutes or re-signs only for a matching host, method and path. Without the flag, the shell inherits the whole environment, including `*_KEY` and `*_TOKEN` variables.
- **Muse** **[code]**: an API key is saved as a connector with a list of hosts and a placement (bearer header, custom header, URL path segment or query parameter). Inferred: Meta's server adds it to requests to those hosts.
- **Grok Bot** **[code, inferred]**: "bot secrets" have environment-variable names and are pushed to the bot's cloud box. Inferred: plain environment variables. No redaction of shell output found.

Three of four keep the key away from the agent with a placeholder plus a proxy. None limits keys to "web requests only".

### Logins

- **Grok Bot** **[code]**: the agent raises a credential request card. For 1Password, you approve in 1Password, and its browser extension fills the page inside the bot's box. Each item has site rules (exact host and port, or registrable domain). The card warns: "A lookalike site could take your password."
- **Claude** **[code]**: a password manager partner (probably 1Password, inferred). The agent can request, list and fill. A request names the site and a reason. You approve each one in the password manager. The value passes "on the device between the password manager, its browser extension and the page". The page tree sent to the model never includes password, one-time-code or card field values.
- **Muse** **[strings]**: the agent posts a `password://service` or `api-key://service` link; you type the value in a dialog. Logins go to "a secure credential store that Muse can't see". 1Password is "coming soon".
- **Arden today** **[code]**: already at this level. It types only into a password field, only on the saved site, never in an embedded frame, takes no screenshot afterwards, and scrubs the value from tool output (`app/apps/desktop/electron/browser-secret-fill.cjs`).

### Cards and purchases

- **Grok Bot** **[code]**: the real card never reaches the page. The agent raises a purchase request (amount, currency, merchant name and URL). You approve it with a passkey. The result is a one-time Stripe Link payment token. Other payment methods: X Money, Shop Pay.
- **Muse** **[strings]**: "Link generates a one-time use virtual credit card for each purchase that your agent makes. The agent never sees your payment info directly." A virtual card "expires in 12 hours" and has a maximum total. Also Shop Pay and PayPal. "Nothing publishes, sends or spends without your approval."
- **Claude** **[strings]**: tells users to avoid financial transactions. The password manager partner can fill a card on the device.
- **Nobody** stores the real card number and has the agent's own app type it into a checkout page. That is what the Arden draft shows today.

### When nobody is there

- **Muse** **[code]**: a background task waits in the state "Background waiting for approval". An unanswered approval expires: "wasn't answered in time, so nothing was done".
- **Grok Bot** **[code]**: requests can be escalated to a messaging channel. Routines pause "while you were away to avoid wasted spend".
- **Claude** **[code]**: a background turn is refused: "No one is present to approve". Scheduled runs reset to manual approval.

### What the agent can list

All four: names and safe details only (title, kind, sites). Never values.

### What this changes for Arden (written 2026-11-16; replaced by "Design review" above)

1. **Keys.** The reference design is a placeholder in the shell plus a local proxy that swaps in the key for allowed hosts. Start with Arden's own web request tool (no proxy needed), then add the proxy for shell commands. Never put the real key in the environment.
2. **Cards.** Open decision. The draft's "Add a card" dialog (number and security code stored on the Mac, typed into the page) is weaker than both products that ship purchases. Their design is a one-time virtual card per purchase through Stripe Link, approved each time. Not checked: whether Link's agent payment API is open to an app like Arden.
3. **Unattended runs.** Wait as a card in the Space chat and expire if unanswered. Arden already does this for other approvals.
4. **Listing.** Names and sites only. Matches the draft.
5. **To check in Arden:** that the browser snapshot sent to the model leaves out password, one-time-code and card field values, as Claude's does.

## One-time cards through Link: web check (2026-11-17)

Tags here: **[Stripe]** read on Stripe's own page or repository. **[secondary]** a blog or changelog.

- **It is real and public.** Stripe launched "Link wallet for agents" on 2026-04-29 **[Stripe blog]**. The docs name is Link Agent Wallet.
- **There is open code.** `stripe/link-cli` on GitHub, MIT license, about 900 stars. It has a command-line tool, an MCP server mode, and SDKs for TypeScript, Go and Python **[Stripe repo]**.
- **The flow** **[Stripe repo, blog]**:
  1. The user connects their Link account once (`link-cli auth login`: a URL and a short phrase).
  2. The agent creates a spend request: merchant name and URL, amount, and a reason of at least 100 characters.
  3. The user gets a push notification and approves in the Link app or on the web. They have 30 minutes.
  4. Link returns a one-time card: number, security code, expiry, billing address.
  5. The agent pays at any normal web checkout. The card "works anywhere", not only at Stripe sellers.
- **Limits** **[Stripe repo]**: US and Canadian Link accounts only. $500 per request, $500 per day, $20,000 per 30 days. Blogs quote other numbers, so check before relying on these.
- **The model can still see the card** unless the app prevents it. The README says to write the card to a file "to avoid leaking card credentials into agent transcripts or logs". For Arden: fetch the card in the host process and type it into the page with the same guarded fill used for passwords.
- **Two ways to integrate** **[Stripe docs]**:
  - The CLI or SDK with the user's own login. "Agent payments don't require a Stripe account". Fits a local app.
  - A registered OAuth client (apply with a form; Stripe sends a client id and secret). It shows Arden's name and logo on the approval screen, but the secret must stay on a server. Arden has no server today.
- **Who else uses it**: Fly.io Sprites **[secondary]**; integrations for Mastra and Eve are in Stripe's repo **[Stripe repo]**; Stripe's blog names OpenClaw as an example. Muse and Grok Bot matched this flow in their own code (see above).
- **Other products with the same idea**, not checked beyond their own pages: AgentCard, ClawCard (single-use cards on Stripe Issuing), a Crossmint reference app. Visa and Mastercard have agent tokens that Stripe can also issue as a "Shared Payment Token", for shops that support it.

**Owner, 2026-11-17: "we're not in us/canada".** Link is not usable for Arden now. The text below describes what the draft would become if that changes.

**What this would mean for the draft:** the "Cards" section becomes one row, "Link", with Connect and Disconnect. The "Add a card" and "Edit a card" dialogs go away. The payment card in chat stays, but approval happens in the Link app instead of Touch ID.

**Not checked:** fees for the user; whether approval can happen inside Arden instead of the Link app; behavior outside the US and Canada.

Sources: https://github.com/stripe/link-cli · https://stripe.com/blog/giving-agents-the-ability-to-pay · https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet · https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet/oauth · https://fly.io/changelog/link-agent-wallet/

## Smallest useful version

Two things, both on the vault Arden already has:

1. The agent asks for a secret by name; you type it into a masked card; the chat shows only the name.
2. The agent uses it by name; the server puts the value in.

Everything in the list below is optional and can wait until someone asks for it.

## Full list of options (not a plan)

1. **Masked secret prompt in chat.** The agent asks for a key by name; the user types it into a masked card; the chat shows only the name. Seen in Grok Bot (inline form, save to vault) and Claude ("needs credentials to continue").
2. **Use by name, bound to hosts.** The server adds the value to a web request or command only for the hosts the user allowed. Seen in Claude (allowed hosts, allow + inject).
3. **Refuse password fields.** Browser and Mac-app tools refuse to type into a password field and tell the agent to ask or use a saved login. Seen in Muse. Cheap, and worth doing even without a vault.
4. **Vault page in Settings.** Name, kind, sites, last used. Test before save, rotate, never show a value again. Seen in Claude and Grok Bot.
5. **Saved logins for the browser.** Login plus sites. The tool fills the form on a matching site; the model sees "filled login for github.com". Seen in Grok Bot and Muse.
6. **Scope per Space.** A secret is global or belongs to one Space. Seen as per bot (Grok Bot), per repo (Codex), per org, workspace and channel (Claude).
7. **Scrub secrets from transcripts and tool output.** Pattern-based, plus exact match on vault values. Seen in Codex and Claude.
8. **Password manager link.** The user approves each request in 1Password. Seen in Claude, Grok Bot, and announced for Muse.
9. **Cards and addresses for checkout.** Last, and maybe never. Only Grok Bot has it, behind a flag. Claude tells users to avoid payments. Demand is low: 20% of people give an agent financial access (`INTEGRATIONS_RESEARCH.md`).

## What I did not check

- How Grok Bot's agent uses a vault item at run time.
- Muse's web interface bundle (`Resources/hatch`) and its settings pages. I read text in the main binary only.
- Claude's code behind the interface text; I read the labels, not the logic. Whether credential vaults apply to the personal desktop app or only to managed agents is not clear from the labels.
- Codex desktop, and whether Codex has a CLI command to set secrets.
- Arden's `credentials/vault.ts`, how Electron encrypts the vault, and the approval code.
- The ChatGPT app (dots).
