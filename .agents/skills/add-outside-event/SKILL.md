---
name: add-outside-event
description: Use when an external source (email, GitHub notification, app event) should trigger an Automation.
---

# Add an outside event

Use this when something outside Arden (an email, a GitHub notification, an app
event) should start an Automation. Outside code never queues a run itself: a
signal adapter stores items and a producer publishes its events.

A source provides four things:

- `eventKey`: the event's identity. A run is queued once per `eventType:eventKey`.
- A cursor: a string saved in the same transaction as the fetched items or queued runs.
- `context`: JSON that trigger fields such as `item.title` are read from.
- The text the run is told: protocol metadata in `SIGNAL_SOURCES` plus `event-describe.ts` and `event-words.ts`.

## 1. Define the signal source and event

In `libs/protocol/src/signals/schema.ts` and `libs/protocol/src/signals/index.ts`,
add the source to `SIGNAL_SOURCE`, `SIGNAL_SOURCES`, `ITEM_EVENT_TYPE`,
`CONNECTION_EVENT_TYPE`, and `CONNECTION_EVENTS`.

In `libs/protocol/src/automations/triggers.ts`, add the type to
`AUTOMATION_EVENT_TYPE` and an entry to `AUTOMATION_EVENTS` (`ITEM_EVENTS` is
derived automatically from `SIGNAL_SOURCES`). A field is a path in `context`:

```ts
  "email.received": {
    event_type: "email.received",
    audience: "user",
    label: "New email",
    name: "New email",
    sentence:
      "Runs for each new email Arden fetches from a connected Gmail account, about five minutes after it arrives.",
    each: "new email",
    fields: [
      { field: "item.title", label: "Subject", hint: "", type: "str", operators: TEXT_OPERATORS },
      { field: "item.sender", label: "From", hint: "", type: "str", operators: TEXT_OPERATORS }
    ]
  },
```

## 2. Write the adapter or producer

Something that arrived (a mail, a notification, a changed calendar event, a
Linear update, an iMessage) is stored as a connection item first, so a Space,
Home and every Automation see the same event.

1. Add a `SignalSourceAdapter` under `apps/server/src/signals/adapters/` (for
   example `apps/server/src/signals/adapters/gmail.ts` or
   `apps/server/src/signals/adapters/calendar.ts`) implementing `policy`,
   `available`, `listTargets`, `baseline("initial" | "reenable")`, `poll`,
   `toTriggerEvent`, `resolveUrl`, and `openHint`.
2. Register the adapter in `SIGNAL_ADAPTERS` inside `apps/server/src/signals/registry.ts`.
3. `apps/server/src/signals/runtime.ts` supervises one fiber per source, saves
   items via `store.saveFetch`, and triggers `AutomationTriggers.publishConnectionItems()`
   immediately whenever items are inserted.
4. `apps/server/src/automations/producers/connection-item.ts` automatically
   delegates `connectionItemEvent` and `signalItemEventProducers()` to
   `SIGNAL_ADAPTERS`.

Only a source that is not an arrival keeps its own producer: a clock-based
event (`apps/server/src/automations/producers/calendar.ts`, an event about to
start) or a stream that exists only while an Automation listens (`mcp.event` in
`apps/server/src/automations/event-producers.ts`, which calls
`triggers.readSourceCursor(ref)`, then `triggers.publishSourceEvents({ ...ref, events, cursor })`).

- An outside event has `producedBy: null` and `chainDepth: 0`.
- No cursor yet or re-enabling after OFF: run `baseline` and never replay old history.
- Arden's own write can cause it (a mail Arden sent): set `touches`.

## 3. Register it

Item events registered in `SIGNAL_ADAPTERS` are spread into `producers` in
`apps/server/src/automations/event-producers.ts` via `...signalItemEventProducers()`.
Non-item producers are registered explicitly in `producers` there so
`apps/server/src/automations/trigger-producers-runtime.ts` polls them and
`apps/server/src/persistence/sqlite/automation-event-dispatch.ts` queues runs.

## 4. Tell the run

Add the event type to the generic item arm (or a dedicated arm) in
`apps/server/src/persistence/automations/event-describe.ts` (rendered by
`apps/server/src/persistence/automations/event-text.ts`) and in
`apps/server/src/persistence/automations/event-words.ts`. Standard item events
reuse `SIGNAL_SOURCES` metadata and tell the run `connection_item_read(item=...)`.

- Every event names a read that opens what it is about.

## Check

```bash
cd apps/server && bun run typecheck && bunx vitest run test/automation-chain-depth.test.ts
```

It takes about 20 seconds and must end with:

```
 Test Files  1 passed (1)
```

What each failure means:

- `Property '"<type>"' is missing` in `triggers.ts`, `registry.ts`, or `event-producers.ts`: step 1, 2, or 3.
- `Function lacks ending return statement` in `event-describe.ts` or `event-words.ts`: step 4.
- `wakes the others once, never the producer`: dispatch itself broke, not your source.
