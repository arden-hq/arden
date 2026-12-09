---
name: automation-design
description: Design and revise recurring or triggered Automations so every run finishes cleanly, avoids backlog accumulation, and reports only real signal.
version: 1.0.0
tool_group: Creating and revising Automations
user_invocable: true
---

# Automation Design Skill

Load this Skill before creating or revising an Automation (`automation_create`, `automation_update`).

## Ship working levers, not endless audits

- When the user asks to build, fix, or upgrade an Automation, ship a working script and prompt, test it live once or twice, and wire it up. Do not stall in multi-pass shadow audits, comparison reports, or "recommend no switch" loops.
- Stop to ask only at a real risk or permission boundary (for example, enabling automatic external submissions or granting a new standing permission rule).

## Scope and triggers

- Give each Automation one clear job that finishes its full scope in a single run. Never design a recurring sync that permanently leaves leftovers to accumulate run after run.
- Split unrelated jobs or auth boundaries into separate Automations (for example, public web feeds versus a private signed-in dashboard).
- Prefer event triggers over frequent polling when an event exists; set `cooldown_minutes` for bursty sources.
- Choose `fresh` context for routine scans and briefings; choose `continue` only when the Automation genuinely needs prior chat turns.

## Unified connection events and switches

- Arden exposes unified connection event triggers across connected services: `email.received` (Gmail), `calendar.changed`, `event_approaching`, and `event_ended` (Google Calendar), `github.received` (GitHub), `gitlab.received` (GitLab pending to-dos), `linear.received` (Linear notifications), `sentry.received` (unresolved Sentry issues), `vercel.received` (Vercel deployments reaching `ERROR` or `READY`), `stripe.received` (actionable Stripe payment, dispute, invoice, subscription, and checkout events), and `imessage.received` (Apple Messages).
- Call `automation_list` to check which connection events are currently connected and enabled versus switched off or not connected before choosing an event trigger.
- Per-connection event switches in Settings gate delivery: when a switch is off, Arden does not poll or dispatch that event, and turning it back on baselines the cursor at the head so old history is never replayed.
- Creating or updating an Automation with a disconnected or switched-off connection event still succeeds and returns a note telling you what the user needs to connect or switch on in Settings—surface that clearly to the user instead of claiming the trigger is active.

## Reusable scripts and state (build the lever)

- Whenever an Automation repeats structured fetching, parsing, deduplication, cursors, or state tracking across runs, save a reusable `code_mode` script with `script_save` instead of asking the model to rewrite scraping logic or cram raw state into a capped Memory page every run.
- Inside a saved script, store durable state in its built-in `state` KV handle (`state.get/put/delete/list/entries`, committed atomically on success) and compose smaller saved scripts with `scripts.run("slug@vN", args)`.
- Keep each `code_mode` call fast enough to finish inline (under ~10 s) so Automation runs do not detach before `report`. Split large multi-source syncs into small sequential `scope` calls (never invoke the same stateful script concurrently, since state optimistic locking rejects overlapping writes).
- Prefer compact list endpoints and fetch full detail pages lazily only for selected items, keeping every `web_fetch` response well under its 2 MB limit.
- Test the saved script twice via `code_mode({ script: "<slug>" })` before wiring it into an Automation to verify idempotency and zero duplicates, then pin `<slug>@vN` in the Automation prompt so scheduled runs spend zero tokens on plumbing and reserve LLM turns for judgment and reporting.

## Fan out across sources

- For a large batch or four or more independent read-only sources where parallelism speeds up coverage, instruct the run to load `fan-out` and use `code_mode` (`parallel` with `research` `agent()` workers and a compact `schema`), then merge and write once in the parent. Handle two or three quick sources directly instead of spawning workers.
- Name each parallel branch by source and isolate source-local errors so one failing source never aborts the rest. Do not run parallel writes to the same Memory page or compete over one browser session.

## State, filtering, and idempotency

- Filter at the source before storing; never dump unfiltered bulk inventories into a capped Memory page.
- Track compact incremental state (a watermark, last-seen timestamp, or seen-ID list per source) rather than re-reading a growing chain of archive pages every run. Archive proactively before a page nears its cap.
- For action or maintenance Automations (triage, labeling, drafting, cleanup), make runs idempotent: check current state or markers before acting so retries never duplicate messages, comments, or edits, and bound mutations per run.
- For alerts, record what was already surfaced so an unchanged condition does not re-notify on every run.

## Prompt hygiene and permissions

- Keep the saved prompt self-contained: exact sources, filter criteria, output destination, and reporting threshold. Verify required connectors, accounts, and permissions before enabling; for unattended writes or actions, offer the needed rule upfront with `permission_offer` or specify a safe draft-only fallback.
- For browser or external-submission workflows (such as web forms or job applications), prove the flow interactively on 1 real item first using `browser_task` / `browser_upload`, stop before final submit unless the user explicitly authorized recurring submissions, and offer any needed host-scoped rule upfront with `permission_offer` (for example `browser_act`) so unattended runs do not fail on missing approval.
- When revising an Automation, rewrite the prompt cleanly into one coherent instruction set instead of appending contradictory addenda.

## Verdicts

- State what triggers `report` with `news` versus silent `no_change`.
- Reserve `report` with `blocked` strictly for a broken required source, missing permission or login, or a refused required write — never for empty results or normal incremental progress.
