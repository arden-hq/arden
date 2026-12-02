import { countOf } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { Effect, Schema } from "effect"

import { ACTOR } from "../execution/authority.js"
import {
  SAVED_SCRIPT_SLUG_PATTERN,
  SAVED_SCRIPT_STATUS,
  SavedScriptStore,
  SavedScriptStoreError,
  type SavedScriptSummary
} from "../persistence/scripts/saved-store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import {
  optBool,
  optDesc,
  optInt,
  readToolMeta,
  runEffect,
  strField,
  writeToolMeta
} from "./tool-kit.js"

const SlugSchema = strField(
  "Lowercase kebab-case script slug (for example 'job-radar' or 'fetch-ashby', 1-64 chars).",
  1,
  64
)

const SaveParametersSchema = Schema.Struct({
  slug: SlugSchema,
  description: strField(
    "One-line summary of what this script does so future turns know when to use it.",
    1,
    500
  ),
  code: strField(
    "Deterministic JavaScript async-function body (1-80,000 characters) using Code Mode globals (tools.call, state, scripts.run, parallel, pipeline, args, agent).",
    1,
    80_000
  ),
  inputs: optDesc(
    Schema.Record(Schema.String, Schema.Json),
    "Optional map describing expected args fields and defaults (for example { slug: 'string', limit: 10 }). On update, omitted fields preserve existing values."
  ),
  tags: optDesc(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))).check(
      Schema.isMaxLength(20)
    ),
    "Optional search tags (for example ['jobs', 'ats', 'collector']). Preserved on update when omitted."
  ),
  allowed_tools: optDesc(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))).check(
      Schema.isMaxLength(50)
    ),
    "Optional per-revision allowlist of tool names (plus 'agent' if sub-agents are allowed). Preserved on update when omitted; pass clear_allowed_tools: true to remove."
  ),
  clear_allowed_tools: optBool(
    "Set true on update to explicitly remove an existing allowed_tools restriction."
  ),
  notes: optDesc(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    "Optional revision note describing what changed in this version."
  ),
  scope: optDesc(
    Schema.Literals(["global", "space"] as const),
    "Visibility scope: 'space' restricts the script to the current Space; 'global' makes it visible everywhere. Defaults to 'global' on create and preserves existing scope on update."
  )
})

const SearchParametersSchema = Schema.Struct({
  query: optDesc(
    Schema.String.check(Schema.isMaxLength(200)),
    "Optional search terms matched against slug, description, tags, and inputs. Omit to list available scripts ranked by recent use."
  ),
  include_archived: optBool("Include archived scripts. Defaults to false."),
  limit: optInt("Maximum results to return (1-50). Defaults to 20.", 1, 50)
})

const GetParametersSchema = Schema.Struct({
  slug: SlugSchema,
  version: optInt("Optional revision number to inspect. Defaults to the active version.", 1, 10_000)
})

const ManageParametersSchema = Schema.Struct({
  slug: SlugSchema,
  action: Schema.Literals([
    "rollback",
    "archive",
    "restore",
    "delete",
    "clear_state"
  ] as const).annotate({
    description:
      "Action to perform: 'rollback' activates an older version, 'archive' hides the script while keeping pinned revisions runnable, 'restore' reactivates it, 'delete' permanently removes an unreferenced script + state, 'clear_state' empties its KV state."
  }),
  version: optInt(
    "Required when action is 'rollback': target revision number to activate.",
    1,
    10_000
  )
})

const validateAsyncBodySyntax = (code: string): string | undefined => {
  try {
    new Function(`return (async () => {\n${code}\n})`)
    return undefined
  } catch (cause: unknown) {
    return errorMessage(cause, "Invalid JavaScript syntax")
  }
}

const stripQuotedLiterals = (code: string): string =>
  code.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gu, '""')

const validateQuickJsFootguns = (code: string): string | undefined => {
  const cleaned = stripQuotedLiterals(code)
  if (/(?<![.\w$])fetch\s*\(/u.test(cleaned)) {
    return 'Code Mode has no global fetch(). Use await tools.call("web_fetch", { url }) instead.'
  }
  if (/(?<![.\w$])console\.(?:log|warn|error|info|debug)\s*\(/u.test(cleaned)) {
    return "Code Mode has no console object. Use log(message) instead."
  }
  if (/(?<![.\w$])(?:new\s+Date\s*\(|Date\.now\s*\()/u.test(cleaned)) {
    return "Code Mode is deterministic and has no Date global. Pass timestamps via args or track counters/IDs in state."
  }
  return undefined
}

const mapStoreError = (cause: unknown): never => {
  if (cause instanceof SavedScriptStoreError) {
    if (cause.reason === "invalid" || cause.reason === "not_found" || cause.reason === "conflict") {
      throw toolRefusal(cause.message, "Script error")
    }
  }
  throw toolFault(errorMessage(cause, "Saved script store failed"), "Script unavailable")
}

const summaryRecord = (s: SavedScriptSummary) => ({
  slug: s.slug,
  version: s.activeVersion,
  ref: `${s.slug}@v${s.activeVersion}`,
  status: s.status,
  scope: s.spaceId === undefined ? "global" : "space",
  description: s.description,
  tags: [...s.tags],
  inputs: s.inputs,
  ...(s.allowedTools === undefined ? {} : { allowed_tools: [...s.allowedTools] }),
  run_count: s.runCount,
  failure_count: s.failureCount,
  ...(s.lastRunAt === undefined ? {} : { last_run_at: s.lastRunAt }),
  ...(s.lastError === undefined ? {} : { last_error: s.lastError })
})

export const savedScriptTools = Effect.gen(function* () {
  const store = yield* SavedScriptStore
  const sessions = yield* SessionQueries

  const currentSpaceId = async (
    sessionId: string,
    signal: AbortSignal
  ): Promise<string | undefined> => {
    const header = await runEffect(sessions.loadHistoryHeader(sessionId), signal).catch(() => null)
    return header?.spaceId ?? undefined
  }

  return [
    defineServerTool({
      name: "script_save",
      summary: "Saves or updates a reusable Code Mode script.",
      discovery: { group: "scripts" },
      description: [
        "Save a reusable, versioned Code Mode script (a deterministic lever) with its own durable KV `state` namespace.",
        "Default to inline `code_mode` for one-off work. Save a script when the user asks, when setting up a recurring/stateful Automation, or when the same logic is reused across turns. Search first (`script_search`) to avoid duplicates, parameterize inputs, and test via `code_mode({ script: '<slug>' })`.",
        "Note: `parallel(...)` and `pipeline(...)` return `{ status: 'succeeded', value } | { status: 'failed', error }` envelopes (check `r.status === 'succeeded'` and unwrap `r.value`). There is no `fetch`, `console`, or `Date` in Code Mode; use `tools.call`, `log`, and `state`.",
        "Each update creates an immutable revision (`v1`, `v2`, ...) with per-revision `allowed_tools`, preserves omitted fields (`tags`, `inputs`, `allowed_tools`, `scope`), keeps `state` intact, and protects pinned revisions from pruning. Unattended Automations cannot create or overwrite saved scripts."
      ].join(" "),
      parameters: Schema.toStandardSchemaV1(SaveParametersSchema),
      metadata: writeToolMeta({
        effect: "arden_db",
        code_mode: false,
        display_name: "Save script",
        kind: "code",
        approval_preview: "Save a reusable Code Mode script.",
        source: "_code",
        target: "reported",
        concurrency_group: "code_mode",
        destructive: false,
        default_approval: "approve",
        approval_bypass: true
      }),
      execute: async (input, ctx) => {
        if (ctx.run.authority.actor.kind === ACTOR.automation) {
          throw toolRefusal(
            "Unattended Automation runs cannot create or overwrite saved scripts. Draft or update scripts in an interactive chat instead.",
            "Save refused"
          )
        }
        const slug = input.slug.trim()
        if (!SAVED_SCRIPT_SLUG_PATTERN.test(slug)) {
          throw toolRefusal(
            `Invalid script slug "${slug}". Use lowercase letters, digits, and hyphens starting with a letter.`,
            "Invalid slug"
          )
        }
        const syntaxError = validateAsyncBodySyntax(input.code)
        if (syntaxError !== undefined) {
          throw toolRefusal(`JavaScript syntax error: ${syntaxError}`, "Syntax error")
        }
        const footgunError = validateQuickJsFootguns(input.code)
        if (footgunError !== undefined) {
          throw toolRefusal(footgunError, "Unsupported API")
        }
        const callerSpace = await currentSpaceId(ctx.run.sessionId, ctx.signal)
        const existingVisible = await runEffect(store.get(slug), ctx.signal).catch(mapStoreError)
        if (
          existingVisible !== undefined &&
          existingVisible.spaceId !== undefined &&
          existingVisible.spaceId !== callerSpace
        ) {
          throw toolRefusal(
            `Saved script "${slug}" belongs to another Space and cannot be overwritten from here.`,
            "Wrong Space"
          )
        }

        let resolvedSpaceId: string | null | undefined
        if (input.scope === "space") {
          if (callerSpace === undefined) {
            throw toolRefusal(
              "Cannot save a Space-scoped script outside of a Space. Omit scope or set scope: 'global'.",
              "No active Space"
            )
          }
          resolvedSpaceId = callerSpace
        } else if (input.scope === "global") {
          resolvedSpaceId = null
        }

        const resolvedAllowedTools = input.clear_allowed_tools === true ? null : input.allowed_tools

        const saved = await runEffect(
          store.save({
            slug,
            spaceId: resolvedSpaceId,
            description: input.description.trim(),
            code: input.code,
            tags: input.tags,
            inputs: input.inputs,
            allowedTools: resolvedAllowedTools,
            notes: input.notes?.trim()
          }),
          ctx.signal
        ).catch(mapStoreError)

        const payload = {
          created: saved.created,
          unchanged: saved.unchanged,
          ref: `${saved.script.slug}@v${saved.version}`,
          script: summaryRecord(saved.script)
        }
        let preview = `Updated ${saved.script.slug} to v${saved.version}`
        if (saved.created) preview = `Saved ${saved.script.slug}@v${saved.version}`
        else if (saved.unchanged) preview = `No changes (${saved.script.slug}@v${saved.version})`
        return {
          result: JSON.stringify(payload, null, 2),
          preview,
          data: payload
        }
      }
    }),
    defineServerTool({
      name: "script_search",
      summary: "Searches saved Code Mode scripts.",
      discovery: { group: "scripts" },
      description:
        "Search or list saved reusable Code Mode scripts visible in this Space and globally, ranked by recent use. Returns compact summaries with slug, pinned revision ref, inputs, allowed tools, and run health.",
      parameters: Schema.toStandardSchemaV1(SearchParametersSchema),
      metadata: readToolMeta({
        display_name: "Search scripts",
        kind: "code",
        approval_preview: "Search saved Code Mode scripts.",
        source: "_code",
        concurrency_group: "code_mode",
        destructive: false,
        open_world: false,
        idempotent: true
      }),
      execute: async (input, ctx) => {
        const spaceId = await currentSpaceId(ctx.run.sessionId, ctx.signal)
        const results = await runEffect(
          store.search({
            ...(input.query === undefined ? {} : { query: input.query }),
            spaceId: spaceId ?? null,
            includeArchived: input.include_archived ?? false,
            limit: input.limit ?? 20
          }),
          ctx.signal
        ).catch(mapStoreError)
        const payload = { scripts: results.map(summaryRecord) }
        return {
          result: JSON.stringify(payload, null, 2),
          preview: countOf(results.length, "saved script"),
          data: payload
        }
      }
    }),
    defineServerTool({
      name: "script_get",
      summary: "Reads a saved Code Mode script and its revisions.",
      discovery: { group: "scripts" },
      description:
        "Read a saved Code Mode script's source code, metadata, revision history, and stored state keys before auditing, debugging, or updating it.",
      parameters: Schema.toStandardSchemaV1(GetParametersSchema),
      metadata: readToolMeta({
        display_name: "Read script",
        kind: "code",
        approval_preview: "Read a saved Code Mode script.",
        source: "_code",
        concurrency_group: "code_mode",
        destructive: false,
        open_world: false,
        idempotent: true
      }),
      execute: async (input, ctx) => {
        const spaceId = await currentSpaceId(ctx.run.sessionId, ctx.signal)
        const detail = await runEffect(
          store.get(input.slug.trim(), input.version, { spaceId: spaceId ?? null }),
          ctx.signal
        ).catch(mapStoreError)
        if (detail === undefined) {
          throw toolRefusal(
            `Saved script "${input.slug}" was not found in this scope.`,
            "Script not found"
          )
        }
        const payload = {
          ...summaryRecord(detail),
          inspected_version: detail.version,
          code: detail.code,
          ...(detail.notes === undefined ? {} : { notes: detail.notes }),
          revisions: detail.revisions.map((r) => ({
            version: r.version,
            created_at: r.createdAt,
            ...(r.allowedTools === undefined ? {} : { allowed_tools: [...r.allowedTools] }),
            ...(r.notes === undefined ? {} : { notes: r.notes })
          })),
          state_keys: [...detail.stateKeys]
        }
        return {
          result: JSON.stringify(payload, null, 2),
          preview: `${detail.slug}@v${detail.version}`,
          data: payload
        }
      }
    }),
    defineServerTool({
      name: "script_manage",
      summary: "Rolls back, archives, deletes, or resets a saved script.",
      discovery: { group: "scripts" },
      description:
        "Manage a saved Code Mode script: roll back to an earlier revision, archive or restore it, clear its KV state, or permanently delete an unreferenced script.",
      parameters: Schema.toStandardSchemaV1(ManageParametersSchema),
      metadata: writeToolMeta({
        effect: "arden_db",
        code_mode: false,
        display_name: "Manage script",
        kind: "code",
        approval_preview: "Manage a saved Code Mode script.",
        source: "_code",
        target: "reported",
        concurrency_group: "code_mode",
        destructive: true,
        default_approval: "approve",
        approval_bypass: true
      }),
      execute: async (input, ctx) => {
        if (ctx.run.authority.actor.kind === ACTOR.automation) {
          throw toolRefusal(
            "Unattended Automation runs cannot rollback, archive, delete, or clear saved scripts.",
            "Action refused"
          )
        }
        const slug = input.slug.trim()
        const spaceId = await currentSpaceId(ctx.run.sessionId, ctx.signal)
        const visible = await runEffect(
          store.get(slug, undefined, { spaceId: spaceId ?? null }),
          ctx.signal
        ).catch(mapStoreError)
        if (visible === undefined) {
          throw toolRefusal(
            `Saved script "${slug}" was not found in this scope.`,
            "Script not found"
          )
        }

        switch (input.action) {
          case "rollback": {
            if (input.version === undefined) {
              throw toolRefusal("rollback requires a target version number.", "Missing version")
            }
            const updated = await runEffect(store.rollback(slug, input.version), ctx.signal).catch(
              mapStoreError
            )
            const payload = { action: "rollback", script: summaryRecord(updated) }
            return {
              result: JSON.stringify(payload, null, 2),
              preview: `Rolled back ${slug} to v${updated.activeVersion}`,
              data: payload
            }
          }
          case "archive": {
            const updated = await runEffect(
              store.setStatus(slug, SAVED_SCRIPT_STATUS.archived),
              ctx.signal
            ).catch(mapStoreError)
            const payload = { action: "archive", script: summaryRecord(updated) }
            return {
              result: JSON.stringify(payload, null, 2),
              preview: `Archived ${slug}`,
              data: payload
            }
          }
          case "restore": {
            const updated = await runEffect(
              store.setStatus(slug, SAVED_SCRIPT_STATUS.active),
              ctx.signal
            ).catch(mapStoreError)
            const payload = { action: "restore", script: summaryRecord(updated) }
            return {
              result: JSON.stringify(payload, null, 2),
              preview: `Restored ${slug}`,
              data: payload
            }
          }
          case "clear_state": {
            const cleared = await runEffect(store.clearState(slug), ctx.signal).catch(mapStoreError)
            const payload = { action: "clear_state", slug, cleared_keys: cleared }
            return {
              result: JSON.stringify(payload, null, 2),
              preview: `Cleared ${countOf(cleared, "state key")} for ${slug}`,
              data: payload
            }
          }
          case "delete": {
            const deps = await runEffect(store.dependents(slug), ctx.signal).catch(mapStoreError)
            const reasons: Array<string> = []
            if (deps.automations.length > 0) {
              const names = deps.automations
                .map((a) => `"${a.name}" (${a.enabled ? "enabled" : "paused"})`)
                .join(", ")
              reasons.push(`Automation(s): ${names}`)
            }
            if (deps.scripts.length > 0) {
              const parents = deps.scripts.map((s) => `"${s.slug}@v${s.version}"`).join(", ")
              reasons.push(`parent script(s): ${parents}`)
            }
            if (deps.workflows.length > 0) {
              reasons.push(`active/retryable workflow(s): ${deps.workflows.join(", ")}`)
            }
            if (reasons.length > 0) {
              throw toolRefusal(
                `Cannot delete "${slug}" while referenced by ${reasons.join(" and ")}. Update those references first, or archive "${slug}" so pinned revisions keep running.`,
                "Script in use"
              )
            }
            const removed = await runEffect(store.remove(slug), ctx.signal).catch(mapStoreError)
            if (!removed) {
              throw toolRefusal(`Saved script "${slug}" was not found.`, "Script not found")
            }
            const payload = { action: "delete", slug, deleted: true }
            return {
              result: JSON.stringify(payload, null, 2),
              preview: `Deleted ${slug}`,
              data: payload
            }
          }
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
