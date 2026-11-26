# Follow an engine change in the app

Use this when the engine gained or changed a protocol field, route or behaviour and
the desktop must adopt it, alone or with the engine change. It is one real change
shown file by file: a reply can quote up to 10 messages (engine `fd7d809`, app
`25d1b1c`). Copy its shape. That commit bumped an engine release; steps 1 and 7
replace the bump today.

## 1. Use your engine checkout

The desktop reads the engine through `.engine`, a symlink, at the commit in
`.engine-pin`. To change both repos, keep the engine beside the app as `../engine`
and run `just engine local` in the app. `.engine` then points at `../engine`,
uncommitted changes included. From a worktree of the app, `local` and `pin` use the
engine beside the app's main checkout.
Typecheck and tests read the engine's TypeScript source and see a change at once.
The server the app runs is built: run `just build` in `../engine` after each change.

## 2. The protocol type (engine side)

`.engine/libs/protocol/src/chat/contracts.ts` gained
`export const CHAT_REPLY_QUOTES_MAX = 10`, and the request field became
`replyTo?: ChatReplyContext | ReadonlyArray<ChatReplyContext>`.
`.engine/libs/protocol/src/chat/history.ts` now lists them:
`readonly reply_to?: ReadonlyArray<{ message_id; role; content }>`. The app imports the
limit from `@arden-hq/protocol/chat`. Never copy an engine constant into the app.

## 3. The client call

`apps/desktop/src/api/chat.ts` hands the input to `chatRequests.message`, so it did
not change. Both option types in `apps/desktop/src/actions/send-message.ts` and `apps/desktop/src/actions/steering.ts` did:
`replyTo?: ReadonlyArray<ChatReplyContext> | undefined;`.
Past mistake: `apps/desktop/electron/daemon-messages.cjs` kept the old shape (`57e7eed`).

## 4. State

Run the typecheck below; its errors list the rest. `setReplyTo` in
`apps/desktop/src/stores/types.ts` takes `ReadonlyArray<ChatReplyContext> | null`.
`apps/desktop/src/stores/transcript-history.ts` maps the history list with
`msg.reply_to.map((quoted) => ({ messageId: quoted.message_id, … }))`.
Saved state keeps the old shape, and no check sees it: `decodeReplyTo` in
`apps/desktop/src/stores/composer-draft.ts` and `decodeReplyQuotes` in
`apps/desktop/src/stores/pending-steers.ts` accept one quote or a list.
Past mistake: a removed value stayed known; search `apps/desktop` for it (old `e1bed3058`).
Past mistake: the app kept its own copy or clock beside the engine's (`ff79b2c`).

## 5. UI

`apps/desktop/src/features/chat/lib/replyQuotes.ts` holds the rule once: add a quote,
refuse past `CHAT_REPLY_QUOTES_MAX`, and `withoutQuote`.
`apps/desktop/src/features/chat/components/Composer.tsx` draws one banner per quote:

```tsx
                  {replyTo?.map((quoted, index) => (
                    <ComposerReplyBanner
                      key={`reply:${quoted.messageId}:${quoted.content}`}
                      replyTo={quoted}
                      onCancel={() => setReplyTo(withoutQuote(replyTo, index))}
                    />
                  ))}
```
Past mistake: the UI guessed what the engine allows; ask the engine (`7055823`).

## 6. Test

`25d1b1c` had no test. Add a file in `apps/desktop/tests` for the pure rule, shaped
like `apps/desktop/tests/endpointCheck.test.ts`:

```ts
import { expect, test } from "bun:test";
import { withoutQuote } from "@/features/chat/lib/replyQuotes";

const quote = (messageId: string) => ({ messageId, role: "assistant" as const, content: messageId });
test("the last quote removed leaves no reply", () => {
  expect(withoutQuote([quote("a")], 0)).toBeNull();
});
```

## 7. Pin, then commit

Commit in `../engine` and push to the engine's `main` on GitHub. Run `just engine pin`
in the app. It fetches `origin/main` and refuses a commit not on it, or a ref that does
not exist. It writes the full hash to `.engine-pin`; commit that file with the app
change, after `just check`. `just engine sync` goes back to the pin.

## Check

```bash
node tooling/engine-source.mjs check && bun run --cwd apps/desktop typecheck && node tooling/lint.mjs apps/desktop/src/features/chat apps/desktop/src/stores apps/desktop/src/actions/send-message.ts apps/desktop/src/actions/steering.ts && bun run --cwd apps/desktop test
```

Lint the folders you touched; it prints nothing when it passes. It takes about 11 seconds and must end with (the count
grows with your test):

```
Ran 44 tests across 3 files. [650.00ms]
```

What each failure means:

- `The engine in use is …, and .engine-pin names …`: pin or sync (step 7).
- `The engine in use has uncommitted changes`: commit and push in `../engine` (step 7).
- `error TS2345 … Types of property 'replyTo' are incompatible`: that line keeps the
  old shape (steps 3 to 5).
- `arden(source-contracts): Never decide what to draw from a tool's name`: a string
  equals an engine tool name; use `toolDisplay()`.

None of them catch a wrong shape at runtime (decoders throw in `apps/desktop/src/api/core.ts`),
`apps/desktop/electron/daemon-messages.cjs`, the fixture server
`apps/desktop/demo/builder/daemon.ts` (nothing typechecks it) or old saved state.
