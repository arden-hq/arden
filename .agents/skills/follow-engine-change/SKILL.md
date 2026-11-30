---
name: follow-engine-change
description: Use when changing a protocol field, route, or server behavior in libs/ or apps/server and adopting it in apps/desktop.
---

# Follow an engine change in the app

Use this when the engine gained or changed a protocol field, route or behaviour and
the desktop must adopt it in the same branch. It is one real change
shown file by file: a reply can quote up to 10 messages (engine `fd7d809`, app
`25d1b1c`). Copy its shape.

## 1. Change engine and desktop together

Engine libraries (`libs/protocol`, `libs/std`, etc.), server (`apps/server`) and desktop (`apps/desktop`)
live in the same Bun workspace. `apps/desktop` imports `@arden-hq/*` via `"workspace:*"`.
Typecheck and desktop tests read the workspace libraries' TypeScript source directly.
`just build-desktop` (and `just app`) rebuilds the desktop server bundle and library outputs automatically.

## 2. The protocol type (engine side)

`libs/protocol/src/chat/request-schema.ts` defines
`export const CHAT_REPLY_QUOTES_MAX = 10` and the `replyTo` request field.
`libs/protocol/src/chat/history-message-schema.ts` lists them in history:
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
The engine's history projection (`transcript-projection.ts` in its chat server)
maps the history list with `msg.reply_to.map((q) => ({ messageId: q.message_id, … }))`,
and the app reads those transcript rows as they come.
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

## Check

```bash
bun run typecheck:libs && bun run --cwd apps/desktop typecheck && node tooling/lint.mjs apps/desktop/src/features/chat apps/desktop/src/stores apps/desktop/src/actions/send-message.ts apps/desktop/src/actions/steering.ts && bun run --cwd apps/desktop test
```

Lint the folders you touched; it prints nothing when it passes. It takes about 11 seconds and must end with (the count
grows with your test):

```
Ran 44 tests across 3 files. [650.00ms]
```

What each failure means:

- `error TS2345 … Types of property 'replyTo' are incompatible`: that line keeps the
  old shape (steps 3 to 5).
- `arden(source-contracts): Never decide what to draw from a tool's name`: a string
  equals an engine tool name; use `toolDisplay()`.

None of them catch a wrong shape at runtime (decoders throw in `apps/desktop/src/api/core.ts`),
`apps/desktop/electron/daemon-messages.cjs` or old saved state.
