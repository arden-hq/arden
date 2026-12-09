import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { Effect, Option, Schema } from "effect"

import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../wiki/authority.js"
import { directorySections } from "../wiki/collections.js"
import { WikiReportContentSchema } from "../wiki/page-change.js"
import { Wiki } from "../wiki/service.js"
import { resolveAutomation } from "./automation-records.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolRefusal } from "./tool-failure.js"
import { applyTool, optDesc, params, strField } from "./tool-kit.js"
import {
  MAX_WIKI_CONTENT_CHARS,
  loadSnapshot,
  runWiki,
  wikiFailure,
  wikiWriteMeta
} from "./wiki-access.js"
import { agentOrigin, readRunCause, readWikiRun, writeIdentity } from "./wiki-identity.js"
import { assertCleanWikiSources, sanitizeWikiProse } from "./wiki-prose.js"
import { directoryReceipt, pageReceipt, writtenPageData } from "./wiki-records.js"

const directoryOutcome = (
  directory: string,
  pagePath: string,
  changed: boolean,
  adopted: boolean
) => {
  if (!changed)
    return {
      result: `Wiki directory ${directory}/ already has the requested contract.`,
      preview: "Wiki directory unchanged"
    }
  if (adopted)
    return {
      result: `Opened ${directory}.md as ${pagePath} with the same page identity and history.`,
      preview: "Wiki directory opened"
    }
  return {
    result: `Created Wiki directory ${directory}/ with contract ${pagePath}.`,
    preview: "Wiki directory created"
  }
}

export const wikiReportTools = Effect.gen(function* () {
  const wiki = yield* Wiki
  const runs = yield* RunQueries
  const automations = yield* AutomationCatalog
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(SessionQueries))
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SpaceStore))
  const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkStore))
  return [
    defineServerTool({
      name: "wiki_create_directory",
      summary: "Adds a folder to memory.",
      discovery: { group: "wiki_admin" },
      description:
        "Create one managed Wiki directory with a complete README contract, or bind an empty directory to a personal Automation for managed reports by supplying automation_ref. " +
        "The parent must already exist for nested paths. If <path>.md owns the name and is safe to move, it becomes <path>/README.md with the same page identity and history. " +
        "When automation_ref is given, works only in a chat with the user, requires a nonempty ## Records section, and enables wiki_publish_report for that Automation. " +
        "Repeating the same contract changes nothing. Asks by default, except in Memory runs.",
      parameters: params({
        path: strField(
          "Relative POSIX directory path without a trailing slash, such as 'people', 'projects/research', or 'sources/activity'.",
          1,
          4_096
        ),
        body: strField(
          "Complete Markdown contract containing exact ## Purpose, ## Producers, ## Consumers, ## Boundaries, and ## Retention headings with nonempty sections. Add ## Records when binding an automation_ref.",
          1,
          MAX_WIKI_CONTENT_CHARS
        ),
        automation_ref: optDesc(
          Schema.NonEmptyString,
          "Optional exact automation_ref from automation_create or automation_list to bind this directory for managed wiki_publish_report outputs."
        ),
        retention_days: optDesc(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_650 })),
          "Optional explicit frontmatter retention window in days for automation-published dated records in this folder."
        ),
        max_pages: optDesc(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
          "Optional explicit frontmatter maximum count of automation-published dated records to keep in this folder."
        ),
        dedup_per_day: optDesc(
          Schema.Boolean,
          "Optional explicit opt-in to recoverably compact strictly superseded same-day automation snapshots in this folder."
        )
      }),
      metadata: wikiWriteMeta({
        display_name: "Create Wiki Directory",
        approval_preview: "Create a Memory folder.",
        default_approval: "ask",
        scopes: ["memory_capture"],
        unattended_scope: "memory_capture",
        destructive: false
      }),
      execute: async (input, ctx, effects) => {
        const retentionMeta: Record<string, unknown> = {
          ...(input.retention_days === undefined ? {} : { retention_days: input.retention_days }),
          ...(input.max_pages === undefined ? {} : { max_pages: input.max_pages }),
          ...(input.dedup_per_day === undefined ? {} : { dedup_per_day: input.dedup_per_day })
        }
        const metadata = Object.keys(retentionMeta).length > 0 ? retentionMeta : undefined
        if (input.automation_ref !== undefined) {
          if (
            (await readWikiRun(runs, { ...ctx.run, signal: ctx.signal })).context.origin.kind !==
            RUN_ORIGIN.chat
          )
            throw toolRefusal(
              "Configure report destinations in the user's setup conversation",
              "Report setup requires a user Chat"
            )
          if (!directorySections(input.body).get("Records"))
            throw toolRefusal(
              "The contract needs a nonempty ## Records section",
              "Missing record conventions"
            )
          const cause = await readRunCause(runs, { ...ctx.run, signal: ctx.signal })
          const automation = await resolveAutomation(automations, input.automation_ref, ctx.signal)
          const result = await applyTool(
            effects,
            wiki.createDirectory({
              path: input.path,
              body: input.body,
              producerAutomationId: automation.task_id,
              ...(metadata === undefined ? {} : { metadata }),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              commit: {
                actor: "Agent",
                origin: agentOrigin(ctx.run.sessionId, cause),
                reason: `Configure reports for ${automation.name}`
              }
            }),
            ctx.signal,
            wikiFailure
          )
          return {
            result:
              `Report destination: ${input.path}. Contract: ${result.page.path}. ` +
              `Use wiki_publish_report from ${automation.name}; include period, original source references and meaningful subject links.`,
            preview: result.changed
              ? "Report destination configured"
              : "Report destination unchanged",
            data: {
              directory: input.path,
              page: writtenPageData(result.page),
              changed: result.changed
            },
            ...(result.changed ? { host: directoryReceipt(ctx, result.page) } : {})
          }
        }
        const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
        const created = await runWiki(
          wiki.createDirectory({
            path: input.path,
            body: input.body,
            ...(metadata === undefined ? {} : { metadata }),
            authority: identity.authority,
            commit: {
              actor: identity.actor,
              origin: identity.origin,
              reason: `create Wiki directory ${input.path}`
            }
          }),
          ctx.signal
        )
        if (created.changed) effects.applied()
        else effects.unchanged()
        ctx.run.observations.observe(created.page.pageId, created.page.version)
        return {
          ...directoryOutcome(input.path, created.page.path, created.changed, created.adopted),
          data: {
            directory: input.path,
            page: writtenPageData(created.page),
            changed: created.changed,
            adopted: created.adopted
          },
          ...(created.changed ? { host: directoryReceipt(ctx, created.page) } : {})
        }
      }
    }),
    defineServerTool({
      name: "wiki_publish_report",
      summary: "Publishes a memory report.",
      discovery: { group: "wiki_admin" },
      description:
        "Publish a report in this Automation's configured Memory destination: the rolling page each run replaces, or a dated page when the directory keeps a history. " +
        "Adds stable identity, revisions, source metadata, search and change events. Identical retries are unchanged; " +
        "read an existing report before revising it. Works only in a run of the Automation bound to that directory; filenames do not grant authority.",
      parameters: Schema.toStandardSchemaV1(
        WikiReportContentSchema.mapFields((fields) => ({
          path: fields.path.annotate({
            description:
              "Exact .md path directly inside this Automation's configured report directory; follow its Records convention."
          }),
          title: fields.title.annotate({
            description: "Short human-readable title including the report date or period."
          }),
          body: fields.body.annotate({
            description:
              "Useful Markdown summary with meaningful subject wikilinks, clickable Markdown links ([Title](arden:...) or [Title](https://...)), uncertainty and coverage gaps. Never write bare arden: text, raw UUIDs, message numbers, or internal IDs in prose. Never invent activity or copy raw logs."
          }),
          period: fields.period.pipe(
            Schema.annotateEncoded({
              description:
                "Actual observation interval as ISO timestamps with explicit offsets. The server stores one UTC interval; do not include publication time or duplicate timezone conversions."
            })
          ),
          sources: fields.sources.annotate({
            description:
              "One to thirty exact original source references (URLs, arden: links, or friendly item refs from the supplied evidence). Never fabricate references or pass raw UUIDs."
          })
        }))
      ),
      metadata: wikiWriteMeta({
        display_name: "Publish Memory Report",
        approval_preview: "Publish this Automation's sourced Memory report.",
        default_approval: "ask",
        scopes: ["reports"],
        unattended_scope: "reports",
        destructive: false
      }),
      execute: async (input, ctx, effects) => {
        const {
          context: { origin }
        } = await readWikiRun(runs, { ...ctx.run, signal: ctx.signal })
        const cause = await readRunCause(runs, { ...ctx.run, signal: ctx.signal })
        if (origin.kind !== RUN_ORIGIN.automation || cause.automationId === undefined)
          throw toolRefusal(
            "Only an Automation run can publish its managed report",
            "No report producer"
          )
        const snapshot = await loadSnapshot(wiki, ctx.signal)
        assertCleanWikiSources(input.sources)
        const body = await sanitizeWikiProse({
          body: input.body,
          snapshot,
          sessions,
          spaces,
          work,
          automations,
          signal: ctx.signal
        })
        const existing = snapshot.pages.find((page) => page.resource.path === input.path)
        const result = await applyTool(
          effects,
          wiki.publishReport({
            ...input,
            body,
            producerAutomationId: cause.automationId,
            producerChainDepth: cause.wakeDepth,
            runId: ctx.run.runId,
            expectedVersion:
              existing === undefined
                ? undefined
                : ctx.run.observations.observed(existing.page.pageId)
          }),
          ctx.signal,
          wikiFailure
        )
        ctx.run.observations.observe(result.page.pageId, result.page.version)
        return {
          result: `${result.changed ? "Published" : "Unchanged"} report: ${result.page.path}`,
          preview: result.changed ? "Memory report published" : "Memory report unchanged",
          data: { page: writtenPageData(result.page), changed: result.changed },
          ...(result.changed
            ? {
                host: pageReceipt({
                  ctx,
                  page: result.page,
                  beforeVersion: existing?.resource.versionId ?? "absent"
                })
              }
            : {})
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
