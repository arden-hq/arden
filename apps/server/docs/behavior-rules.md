# Behavior rules

Rules that a change to the server must keep.

## Child agents

A detached child agent saves its result in a delivery outbox. The server adds it to the pending input of the parent. The loop reads it at the next model step. An idle parent starts a continuation. `agent_message` works only inside one agent family.

## Tasks in a chat

A Task with `runs_in: "chat"` takes its next step in its chat as a hidden turn. Every Task owns a shared `task:<item_id>` execution budget from creation so setting or changing `token_budget` later preserves tokens already spent. A spent budget stops the Task until the person raises it. Unattended Task execution runs under the `background` quota class (`backgroundLimit`). The person's own chats and their user Automations start Tasks via `task_start`; `Events` posts also create a Space Task on delivery when the Space's `inference.enabled` policy is enabled and no Task already owns that thread. Other background workers (Task workers, sub-agents, and other system automations) cannot call `task_start`.

## Queued messages

`PUT /sessions/:sessionId/queue` takes `{ "client_ids": [...] }`, the full wanted order. If the queue changed, the server rejects the request and the client must reload.

## Wiki events

A Wiki commit is the source of `wiki.changed` events. A queue failure leaves the save done and the event pending. A retry runs every minute.

## Job classes

`scheduled_tasks.purpose` is `user_automation`, `task_execution` or `system`. The server never parses a job ID to classify it.

## Retiring a built-in Automation

A job with an unknown handler fails at claim. Removing an ID from `SYSTEM_HANDLER_IDS` must ship a numbered migration in the same change. The migration moves its rows off the ID.

## Automatic compaction

At 70% of a model's compaction trigger, a run starts one background summary of its active context. The run never waits for it. At the next step boundary, a finished summary is committed only if the context generation is unchanged and the summarized messages are still the active prefix. Messages added after the snapshot stay verbatim, including open tool calls and background launch receipts. Otherwise it is discarded. At the hard trigger, the run waits for the running summary instead of starting a second one. Each result reports `mode` (`async_inflight`, `sync_blocking` or `idle`) and `blockingMs`.

## Context VM

Code Mode's `ctx` changes only the calling run's own active context. Pins append to the context and come back after compaction within the current model’s pin budget. Providers receive pins and collapse summaries as user-role evidence. Tombstones and collapses wait for the next epoch rebuild in `epoch` mode (the default): compaction, an overflow rebuild, `ctx.flush()`, or a lapsed prompt cache. In `immediate` mode they apply at the next step. A rebuild swaps the active context in one transaction and bumps `context_generation`. It never deletes `session_messages` rows. A collapse summary is stored after the newest message and placed back where its blocks were when the model request is built. Unfinished tool calls, background launches and runtime instruction blocks are protected. Compaction excludes tombstoned blocks from the summary request and applies pending edits in the same transaction as the handoff. Research Code Mode can only list, pin and unpin.

## Tools the model sees

A run declares the core tools in scope, plus hosted web search where the route supports it. The list also includes tools that must run directly, such as vault and sign-in tools, turn-ending tools, and a narrow run's own outcome and private tools. The last step of a step-limited run offers only `send_message` for explicit messaging and uses a text reply otherwise.

Every other tool in scope, built-in, Google or MCP, runs inside `code_mode` as `arden.<namespace>.<fn>(args)` or `tools.<name>(args)`. Both forms call the tool by its canonical name, so approvals, the effect ledger and a saved script's `allowed_tools` see the same name. The runtime context lists the namespaces with tool counts; schemas never enter the prompt. `tools.search`, `tools.list` and `tools.describe` find them inside a script. A run without `code_mode` in scope (the aside chat, memory capture, chat summaries, browser workers, and prep, read-only and report runs, which may not start child agents) declares its tools directly. Onboarding-only tools exist only in the onboarding chat.

## Skill index

The Skills section lists groups with counts, summaries and Skill names within 4,096 bytes. Call `skill` with `group` to browse descriptions or with `name` to load a Skill. Code Mode can browse the index through `arden.skills.list(group?)` and `arden.skills.search(query)`. A `/name` in a user message loads that Skill before the answer.

## Detached trace

A finished detached-agent Session keeps its full trace for 24 hours. Then the server keeps only its identity, lineage, state and final result.
## Storage

- `arden.db` holds all product state.
- Wiki Markdown lives under `memory/wiki`. `@arden-hq/revisions` keeps its history. Wiki search scans active Markdown pages directly in memory.
- Local Skills live under `skills`.
- A database change is a numbered migration in `src/persistence/migrations/`. See `AGENTS.md`. Heavy row rewrites are backfills, not migrations.
- `scripts/storage-maintenance.mjs` checks storage and rebuilds the search index. Stop the server first. Pass `--data-root <path> --confirm-stopped`.

## Security

- The listener is on loopback only. Each launch has its own access capability.
- Tokens and the listener address never reach the renderer. The desktop main process owns the ChatGPT sign-in and passes credentials to the server process.
- Access to files, commands and the browser goes through permission rules and approvals. Never use how a screen looks to grant access.
