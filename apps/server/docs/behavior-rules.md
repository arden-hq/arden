# Behavior rules

Rules that a change to the server must keep.

## Child agents

A detached child agent saves its result in a delivery outbox. The server adds it to the pending input of the parent. The loop reads it at the next model step. An idle parent starts a continuation. `agent_message` works only inside one agent family.

## Tasks in a chat

A Task with `runs_in: "chat"` takes its next step in its chat as a hidden turn. Every Task owns a shared `task:<item_id>` execution budget from creation so setting or changing `token_budget` later preserves tokens already spent. A spent budget stops the Task until the person raises it. Unattended Task execution runs under the `background` quota class (`backgroundLimit`). The person's own chats and their user Automations start Tasks via `task_start`; `Events` posts also create a Space Task on delivery when the Space's `inference.enabled` policy is enabled and no Task already owns that thread. Other background workers (Task workers, sub-agents, and other system automations) cannot call `task_start`.

## Detached commands

`exec_command` waits up to 240 seconds for a noninteractive command and stops it on timeout. With interactive sessions available, it waits up to 30 seconds before detaching. SQLite records a detached command before its ID is returned. Command IDs are short integers from a sequence SQLite keeps, so they never repeat after their rows are deleted. The delivery scheduler tells the chat when it exits, with its last unread output, after a 1.5-second grace period for `write_stdin` to read the exit. A failed send stays pending. Retries use the same chat message key.

The exit also publishes a `process.exited` event to the owning chat with `terminal_id`, `tool_call_id`, `outcome`, `exit_code` and `signal`. A Code Mode script can use `waitForEvent({ topic: "process.exited", match: { terminal_id } })` for up to 24 hours after the exit. At startup, commands still recorded as running get a restart notice. Arden kills orphaned process groups whose recorded identity still matches and checks that they ended. It publishes a cancelled event only when it confirms the process ended. Otherwise the notice says the command may still be running, and no event is published. Reading process state never blocks the server.

`write_stdin` requires at least one character. It accepts whitespace, newlines and Ctrl-C.

## Queued messages

`PUT /sessions/:sessionId/queue` takes `{ "client_ids": [...] }`, the full wanted order. If the queue changed, the server rejects the request and the client must reload.

## Wiki events

A Wiki commit is the source of `wiki.changed` events. A queue failure leaves the save done and the event pending. A retry runs every minute.

## Job classes

`scheduled_tasks.purpose` is `user_automation`, `task_execution` or `system`. The server never parses a job ID to classify it.

## Retiring a built-in Automation

A job with an unknown handler fails at claim. Removing an ID from `SYSTEM_HANDLER_IDS` must ship a numbered migration in the same change. The migration moves its rows off the ID.

## Automatic compaction

At 70% of a model's compaction trigger, a run starts one background summary of its active context. The run never waits for it. At the next step boundary, a finished summary is committed only if the context generation is unchanged and the summarized messages are still the active prefix. Messages added after the snapshot stay verbatim, including open tool calls and background launch receipts. Otherwise it is discarded. At the hard trigger, the run waits for the running summary instead of starting a second one. Each result reports `mode` (`async_inflight`, `sync_blocking` or `none` when nothing was compacted) and `blockingMs`. Nothing compacts a chat between runs: compaction happens inside a run (in flight, at the hard trigger or on context overflow) or when the person asks for it.

## Context VM

Code Mode's `ctx` changes only the calling run's own active context. Pins append to the context and come back after compaction within the current model’s pin budget. Providers receive pins and collapse summaries as user-role evidence. Tombstones and collapses wait for the next epoch rebuild in `epoch` mode (the default): compaction, an overflow rebuild, `ctx.flush()`, or a lapsed prompt cache. In `immediate` mode they apply at the next step. A rebuild swaps the active context in one transaction and bumps `context_generation`. It never deletes `session_messages` rows. Messages not yet stored keep their place after the rebuild. A collapse summary is stored after the newest message and placed back where its blocks were when the model request is built. Unfinished tool calls, background launches and runtime instruction blocks are protected. Compaction excludes tombstoned blocks from the summary request and applies pending edits in the same transaction as the handoff. Research Code Mode can only list, pin and unpin.

## Browser procedures

A saved browser procedure's script reaches only its leased tab. `ctx`, `blob`, `deliver`, `llm`, `decide`, scratch, saved sub-scripts, agents and durable waits are unavailable to it.

## Tools the model sees

An ordinary chat declares 9 core tools: `ask_user`, `send_message`, `no_reply`, `skill`, `code_mode`, `run_action`, `spawn_agent`, `agent_message` and `report`. Files (`arden.files.*`) and shell (`arden.shell.*`) run inside `code_mode`. Each run declares the core tools in scope, plus supported hosted tools and any other turn-ending tools in scope. The declarations stay fixed during execution. Calls still check live permissions. The last step of a step-limited run offers only `send_message` for explicit messaging and uses a text reply otherwise.

Every other tool that can run in a script, built-in, Google or MCP, runs inside `code_mode` as `arden.<namespace>.<fn>(args)` (and `tools.call(pathOrName, args)` resolves full SDK paths, short `<namespace>.<fn>` paths, and canonical names to the canonical tool ID before RPC). Approvals, the effect ledger and a saved script's `allowed_tools` always see the canonical name. The runtime context prints compact TypeScript parameter signatures upfront for reachable core `arden.files.*` and `arden.shell.*` functions, and lists remaining namespaces with tool counts. `tools.search`, `tools.list` and `tools.describe` discover non-core tools inside a script.

A tool that cannot run in a script and is not in the core is a direct action: vault and payment tools, browser permissions, uploads, tasks and procedures, saved script and workflow administration, Space archive, email compose, computer reset, onboarding imports, and a narrow run's own outcome and private tools. The runtime context lists their names under Direct actions. The model calls one with `run_action({ action, input })`, or reads its input type with `mode: "describe"`. `run_action` itself cannot run in a script. It checks `input` against the action's schema, then runs the action as a nested call of its own tool call through the same toolset: scope, Settings deny rules, approval cards, `always_ask`, Touch ID handoff and the effect receipt all see the action's canonical name. An approval pauses the nested call, and the run resumes the `run_action` call after the decision. A `run_action` call takes its action's concurrency-group lock and, for a state-changing action, its place in the run's queue of state changes, so it never overlaps a direct call in that group that changes state. Its result names the action's own `tool_call_id`, which a run cites as Task evidence. A run whose rules turn `run_action` off sees its actions directly.

When either gateway is unavailable at startup, tools normally routed through it are declared directly if in scope. The aside chat, memory capture, chat summaries, browser workers, prep and report runs use their own tools directly. Onboarding-only tools exist only in the onboarding chat.

## Skill index

The Skills section lists groups with counts, summaries and Skill names within 4,096 bytes. Call `skill` with `group` to browse descriptions or with `name` to load a Skill. Code Mode can browse the index through `arden.skills.list(group?)` and `arden.skills.search(query)`. A `/name` in a user message loads that Skill before the answer.

## Durable script waits

A Code Mode script reads time with `now()`, which records each read so a resumed script sees the same time. `sleepUntil(at)` and `waitForEvent({ topic, match }, { until })` record a wait. An inline script moves to the background first. Then the script stops and holds no runtime. The server's clock (`clockFile` when set) decides when a wait is due. A wake replays the script from its record: finished tool calls, agents, Helper answers and `ctx` changes are reused, and its KV starts from the segment's recorded snapshots. Await each durable wait before starting another. A wait or `continueAsNew` refuses while a tool call, agent or `ctx` call is still running. A woken script's `llm()` and `decide()` calls charge its origin Run's token allowance, even after that Run finished. The server checks the origin's current permissions, including its parents' authority. An Automation event is a wait's event: its topic is the event type and its fields are the event's fields. An event that arrives after the script's segment started still settles a later wait. A wait sees only events its Run may read: an email or calendar event needs the Run's grant for that Google account, a Space's Task event needs a Run in that Space or outside every Space, and any other event needs a Run that acts for the person outside a Space. `process.exited` reaches only its own chat. Each wait call stores the Run's current grants, and a replay refuses an event the Run can no longer read. A `process.exited` wait for one `terminal_id` searches every kept exit and leaves the segment's event position where it was. One SQLite update settles a wait, so an event and a timeout cannot both win. `continueAsNew(input)` refuses while an earlier step may have changed something outside Arden. Otherwise it commits state and closes the segment in the same transaction, then starts the next one with `input` as its args and a fresh record. Settling or cancelling a script deletes its record. The scheduler releases records left by abandoned inline calls. Events older than every open segment are deleted. Inline scratch lives in SQLite per chat.

## Automation event screening

One engine screens an Automation's event wake: read-only QuickJS run by `handler-screen.ts`. For each event it runs the Automation's own event handler, if it has one, and then the event's trigger conditions. A trigger's `run_only_if` sentences stay on the trigger; at screen time they become a one-line handler that asks `decider()` whether the event matches any of them. A handler gets the event, the Automation chat's scratch as `env`, `now()` and a memoized Helper `decider()`; `decider(question)` without text judges the event's readable text, and Events and Check-in add what is known about the owner. It cannot call tools. The handler has 2 seconds of CPU; each `decider()` answer has 20 seconds. `{ wake: false }` records the event as skipped (backend `script` for an own handler, `llm` for trigger conditions) and starts no Automation run. A handler that skips without calling `decider()` uses no model tokens. A failure is reported as `automation.prefilter_fallback`. The event passes the failing stage for ordinary Automations. Check-in skips an event if either stage fails. Check-in and any Automation with its own handler screen every retained event in a batch, including the older ones. Other Automations screen only the newest events and wake with the older ones unchecked when none of those pass. Screening only nominates a wake: leases, quota gating, the chain-depth cap, authority fencing and approvals still decide what the run may do. Briefs reach the run as event handler notes.

## Task done check

`task_finish` with status done cites saved Task files or writes of the current Run. Only a write whose receipt says applied counts. A failed or unconfirmed write is refused. A write that found its target already in the requested state is read evidence: `task_finish` refuses it and `task_criterion_met` records it. With done-when criteria, `task_finish` asks an independent Helper critic first. It sees the criteria, the Task and the recorded evidence; saved files and drafts are marked as not proof of anything done outside Arden, and read evidence as not a write. `unmet` and `uncertain` keep the Task open and return the gap to the run. The finishing transaction checks the Task's direction and recorded evidence again. A change refuses the finish. When the critic cannot answer, Tasks with unverified criteria stay open. A Task without criteria never calls the critic.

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
