import type { SourcePassage } from "../content/content.js"
import { ToolExecutionError, type ToolResult } from "@arden-hq/loop"
import { Effect, Option, Predicate, Schema } from "effect"

import { type ServerTool } from "./define.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { ResearchWorkspace } from "../research/workspace.js"
import { canonicalResearchText } from "../research/workspace-model.js"
import { ResearchWorkspaceError } from "../research/workspace-storage.js"
import { readAgentSessionMetadata } from "../sessions/agent-mode.js"
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { TOOL_SOURCE } from "./tool-scopes.js"
import type { ServerRunContext } from "./run-context.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import type { ToolsetMiddleware } from "../execution/toolset-middleware.js"
import { workflowOperationId } from "../workflows/identity.js"
import { readsOnly } from "../execution/impact.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

export const operationId = (
  ctx: {
    readonly toolCallId: string
    readonly run: Pick<ServerRunContext, "runId">
  },
  name: string
): string => workflowOperationId(ctx.run.runId, ctx.toolCallId, name)

const snapshotRefs = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const sourceLocator = (
  source: Readonly<Record<string, unknown>> | undefined,
  fallback: string
): string => {
  if (source === undefined) return fallback
  if (typeof source["url"] === "string" && source["url"].length > 0) return source["url"]
  if (typeof source["ref"] === "string" && source["ref"].length > 0) return source["ref"]
  return fallback
}

const sourceIdentity = (
  tool: ServerTool,
  args: Readonly<Record<string, unknown>>,
  result: ToolResult
): { readonly locator: string; readonly title: string; readonly publishedAt: string | null } => {
  const sourceRefs =
    Predicate.isObject(result.host) && Array.isArray(result.host["source_refs"])
      ? result.host["source_refs"]
      : []
  const sources = sourceRefs.filter(Predicate.isObject)
  const source = sources.length === 1 ? sources[0] : undefined
  const locator = sourceLocator(source, `${tool.definition.name}:${JSON.stringify(args)}`)
  const publishedAt =
    source !== undefined && typeof source["published_at"] === "string"
      ? source["published_at"].slice(0, 128)
      : null
  return {
    locator: locator.slice(0, 8_000),
    title: (source !== undefined && typeof source["title"] === "string"
      ? source["title"]
      : `${tool.meta.display_name} result`
    ).slice(0, 2_000),
    publishedAt
  }
}

const researchCaptureFailure = (cause: unknown): ToolExecutionError => {
  if (cause instanceof ToolExecutionError) return cause
  return cause instanceof ResearchWorkspaceError
    ? toolFailure(cause, "Research source capture failed")
    : toolFault("Research source capture failed", "Research source capture failed")
}

export const captureResearchSources = (options: {
  readonly run: Pick<ServerToolRun, "runId" | "sessionId">
  readonly tools: ReadonlyArray<ServerTool>
  readonly sessions: SessionQueries["Service"]
  readonly workspace: ResearchWorkspace["Service"]
  readonly scrub: (text: string) => Promise<string>
}): ToolsetMiddleware & Required<Pick<ServerRunContext, "offerSource">> => {
  const { run, sessions, workspace } = options
  const toolsByName = new Map(options.tools.map((tool) => [tool.definition.name, tool]))
  const pending = new Map<string, ReadonlyArray<SourcePassage> | undefined>()
  return {
    offerSource: (id, passages) => {
      if (pending.has(id)) pending.set(id, passages)
    },
    execute: async (request, next) => {
      const tool = toolsByName.get(request.name)
      if (
        tool === undefined ||
        !readsOnly(tool.meta) ||
        tool.meta.source === TOOL_SOURCE.research
      ) {
        return next(request)
      }
      const snapshot = await runEffect(sessions.loadHeaderSnapshot(run.sessionId), request.signal)
      const agent =
        snapshot?.header.sessionType === SESSION_TYPE.agent
          ? readAgentSessionMetadata(snapshot.metadata)
          : null
      if (agent?.mode !== AGENT_MODE.research) return next(request)
      if (agent.researchWorkspaceId === null)
        throw toolRefusal(
          "This research agent has no workspace. Source reads are unavailable for every path; changing files will not repair it. Report the blocker instead of retrying other files.",
          "Research source capture failed"
        )
      const id = request.toolCallId
      pending.set(id, undefined)
      let result: ToolResult
      let passages: ReadonlyArray<SourcePassage> | undefined
      try {
        result = await next(request)
        passages = pending.get(id)
      } finally {
        pending.delete(id)
      }
      if (result.is_error === true) return result
      const parts = passages?.filter((part) => part.text.length > 0)
      if (parts?.length === 0) return result
      const texts =
        parts === undefined
          ? [result.content]
          : await Promise.all(parts.map((part) => options.scrub(part.text)))
      const captured = await runEffect(
        workspace
          .captureSources({
            workspaceId: agent.researchWorkspaceId,
            operationId: workflowOperationId(run.runId, id, "research_capture_passages"),
            ...sourceIdentity(tool, request.args, result),
            texts
          })
          .pipe(Effect.mapError(researchCaptureFailure)),
        request.signal
      )
      const refs = snapshotRefs(captured.result["snapshot_refs"])
      if (Option.isNone(refs) || refs.value.length !== texts.length)
        throw toolFault(
          "Research source references do not match the read",
          "Research source capture failed"
        )
      const labels = refs.value.map((ref, index) => {
        const part = parts?.[index]
        if (part === undefined || texts.length === 1) return ref
        const range =
          part.firstLine === part.lastLine
            ? `line ${part.firstLine}`
            : `lines ${part.firstLine}-${part.lastLine}`
        return `${ref} (${range})`
      })
      const revision = captured.revision
      return {
        ...result,
        content: `${canonicalResearchText(result.content)}\n\n[Research snapshot: ${labels.join(", ")}; workspace revision: ${revision}]`,
        host: {
          ...result.host,
          research_snapshot:
            refs.value.length === 1
              ? { snapshot_ref: refs.value[0], revision }
              : { snapshot_refs: refs.value, revision }
        }
      }
    }
  }
}
