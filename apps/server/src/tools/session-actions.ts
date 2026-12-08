import { errorMessage } from "@arden-hq/std/errors"
import type { ToolApprovalContext, ToolContext, ToolExecutionError } from "@arden-hq/loop"
import {
  APP_DESTINATION,
  type AppDestination,
  type NavigationRequestedEvent
} from "@arden-hq/protocol"
import {
  AUTOMATION_DESTINATION,
  MEMORY_DESTINATION,
  NAVIGATION_ASKED_BY,
  SESSION_DESTINATION_TURN,
  SETTINGS_DESTINATION_TAB,
  settingsTargetMeta
} from "@arden-hq/protocol/common"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { AppSettingsTabIdSchema, AppSettingsTargetIdSchema } from "@arden-hq/protocol/effect/common"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Effect, Schema } from "effect"
import type { ChatRunnerSendMessageRequest } from "../chat/runner-contract.js"
import { ACTOR, type Actor } from "../execution/authority.js"
import { boundaryReach, refusalPath, VERDICT, type Path } from "../execution/decide.js"
import type { Refusal } from "../execution/refusal.js"
import { recordApplied, type CallEffects } from "../execution/tool-effect.js"
import { memoryHref } from "../lib/memory-link.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { handedCapture, readCapture } from "../persistence/sessions/capture.js"
import { SessionLifecycleEvents } from "../persistence/sessions/events.js"
import type { SessionHistoryHeader } from "../persistence/sessions/model.js"
import { SessionQueries, type SessionQueryFailure } from "../persistence/sessions/queries.js"
import {
  ARCHIVE_WHEN_IDLE,
  SessionStore,
  type SessionListEntry,
  type SessionListQuery,
  type SessionStoreError
} from "../persistence/sessions/store.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import type { ApprovalPresentationDraft } from "../persistence/tools/approval-draft.js"
import { ToolExecutionStore } from "../persistence/tools/store.js"
import { pageWithItem, WorkStore } from "../persistence/work/store.js"
import { Wiki } from "../wiki/service.js"
import { appliedReceipt, chatTarget } from "./call-receipt.js"
import { defineServerTool, type ServerApprovalPrompt, type ServerTool } from "./define.js"
import { refusalError } from "./refusal.js"
import type { SentReceipt, ServerRunContext } from "./run-context.js"
import {
  applySessionStore,
  runSessionQuery,
  runSessionStore,
  sessionWriteMeta,
  trimText,
  unknownSession
} from "./session-browse-scope.js"
import { STORE_REASON } from "../persistence/errors.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalCard,
  approvalPresentation,
  enc,
  opt,
  optDesc,
  params,
  runEffect,
  runTool
} from "./tool-kit.js"

interface SessionActionToolServices {
  readonly store: SessionStore["Service"]
  readonly queries: SessionQueries["Service"]
  readonly automations: AutomationCatalog["Service"]
  readonly spaces: SpaceStore["Service"]
  readonly work: WorkStore["Service"]
  readonly wiki: Wiki["Service"]
  readonly events: SessionLifecycleEvents["Service"]
  readonly executions: ToolExecutionStore["Service"]
}

const SessionRefSchema = Schema.NonEmptyString.check(Schema.isMaxLength(200)).annotate({
  description: "Exact session_ref returned by session_list."
})

const ToolDestinationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("home").annotate({ description: "Open Arden Home." })
  }),
  Schema.Struct({
    kind: Schema.Literal("session").annotate({
      description: "Open one exact Session."
    }),
    session_ref: SessionRefSchema
  }),
  Schema.Struct({
    kind: Schema.Literal("settings").annotate({
      description: "Open Settings, one Settings tab, or one exact setting target."
    }),
    tab: optDesc(
      AppSettingsTabIdSchema,
      "Exact Settings tab id. Optional when target is provided; omit both to open general Settings."
    ),
    target: optDesc(
      AppSettingsTargetIdSchema,
      "Exact Settings target id to focus (such as gmail-events, apple-messages-events, github-events, or usage-limits). Automatically opens its owning tab and sub-page."
    )
  }),
  Schema.Struct({
    kind: Schema.Literal("automation").annotate({
      description: "Open the Automations list or one exact Automation."
    }),
    automation_ref: optDesc(
      Schema.NonEmptyString.check(Schema.isMaxLength(200)),
      "Exact automation_ref from automation_list. Omit to open the Automations list."
    )
  }),
  Schema.Struct({
    kind: Schema.Literal("task").annotate({
      description: "Open one exact Task's panel."
    }),
    task_ref: Schema.NonEmptyString.check(Schema.isMaxLength(1_024)).annotate({
      description: "Exact task_ref, the name in the Task's link (arden:task/<task_ref>)."
    })
  }),
  Schema.Struct({
    kind: Schema.Literal("memory").annotate({
      description: "Open Memory or one exact active Memory page."
    }),
    path: optDesc(
      Schema.NonEmptyString.check(Schema.isMaxLength(4_096)),
      "Exact active .md path from wiki_search or wiki_list_pages. Omit to open Memory."
    )
  }),
  Schema.Struct({
    kind: Schema.Literal("space").annotate({ description: "Open one exact Space." }),
    space_ref: Schema.NonEmptyString.check(Schema.isMaxLength(512)).annotate({
      description: "Exact space_ref from space_list."
    })
  })
]).pipe(
  Schema.toTaggedUnion("kind"),
  Schema.annotateEncoded({
    description: "Arden location to open, selected by kind."
  })
)

type ToolDestination = typeof ToolDestinationSchema.Type

const placeHref = (destination: ToolDestination): string => {
  const part = (kind: string, value: string | undefined) =>
    value === undefined ? `arden:${kind}` : `arden:${kind}/${encodeURIComponent(value)}`
  switch (destination.kind) {
    case APP_DESTINATION.home:
      return "arden:home"
    case APP_DESTINATION.session:
      return part("session", destination.session_ref)
    case APP_DESTINATION.settings:
      if (destination.target !== undefined) {
        const meta = settingsTargetMeta(destination.target)
        return `arden:settings/${encodeURIComponent(meta.tab)}/${encodeURIComponent(meta.id)}`
      }
      return part("settings", destination.tab)
    case APP_DESTINATION.automation:
      return part("automation", destination.automation_ref)
    case APP_DESTINATION.task:
      return part("task", destination.task_ref)
    case APP_DESTINATION.memory:
      return destination.path === undefined ? "arden:memory" : memoryHref(destination.path)
    case APP_DESTINATION.space:
      return part("space", destination.space_ref)
  }
}

const placeResource = (
  destination: ToolDestination,
  label: string
): {
  kind: "target"
  resourceRef: string
  domain: "automation" | "space" | "memory" | "task" | "session" | "other"
  title: string
  href: string
} => {
  const href = placeHref(destination)
  const domain =
    destination.kind === APP_DESTINATION.home || destination.kind === APP_DESTINATION.settings
      ? ("other" as const)
      : destination.kind
  return { kind: "target" as const, resourceRef: `place:${href}`, domain, title: label, href }
}

const resolveDestination = async (
  services: Pick<SessionActionToolServices, "automations" | "spaces" | "work" | "wiki">,
  destination: ToolDestination,
  sessionIdOf: (sessionRef: string) => Promise<string>,
  signal: AbortSignal
): Promise<AppDestination> => {
  switch (destination.kind) {
    case "home":
      return { kind: "home" }
    case "session":
      return {
        kind: "session",
        session_id: await sessionIdOf(destination.session_ref),
        turn: { kind: SESSION_DESTINATION_TURN.latest }
      }
    case "settings":
      if (destination.target !== undefined) {
        const meta = settingsTargetMeta(destination.target)
        return {
          kind: "settings",
          tab: {
            kind: SETTINGS_DESTINATION_TAB.target,
            tab_id: meta.tab,
            target_id: meta.id
          }
        }
      }
      return {
        kind: "settings",
        tab:
          destination.tab === undefined
            ? { kind: SETTINGS_DESTINATION_TAB.general }
            : { kind: SETTINGS_DESTINATION_TAB.tab, tab_id: destination.tab }
      }
    case "automation": {
      if (destination.automation_ref === undefined)
        return { kind: "automation", target: { kind: AUTOMATION_DESTINATION.list } }
      const automations = await runTool(
        services.automations.list(),
        signal,
        "Automation unavailable"
      )
      const automation = automations.find(
        (candidate) => candidate.automation_ref === destination.automation_ref
      )
      if (automation === undefined)
        throw toolRefusal(`No Automation ${destination.automation_ref}`, "Automation not found")
      return {
        kind: "automation",
        target: { kind: AUTOMATION_DESTINATION.automation, task_id: automation.task_id }
      }
    }
    case "task": {
      const task = await runTool(
        services.work.get({ kind: "ref", taskRef: destination.task_ref }),
        signal,
        (error) =>
          error.reason === STORE_REASON.not_found
            ? toolRefusal(`No active Task ${destination.task_ref}`, "Task not found")
            : toolFailure(error, "Work unavailable")
      )
      const page = await runTool(
        services.work.page(pageWithItem(task.item_id)),
        signal,
        "Work unavailable"
      )
      if (!page.items.some((item) => item.item_id === task.item_id))
        throw toolRefusal(`No active Task ${destination.task_ref}`, "Task not found")
      return { kind: "task", item_id: task.item_id }
    }
    case "memory": {
      if (destination.path === undefined)
        return { kind: "memory", target: { kind: MEMORY_DESTINATION.index } }
      const snapshot = await runTool(services.wiki.snapshot(), signal, "Memory unavailable")
      const exists = snapshot.wholeSet.some(
        (record) =>
          record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
          record.resource.path === destination.path
      )
      if (!exists)
        throw toolRefusal(`No active Memory page at ${destination.path}`, "Memory page not found")
      return { kind: "memory", target: { kind: MEMORY_DESTINATION.page, path: destination.path } }
    }
    case "space": {
      const space = await runTool(
        services.spaces.getByRef(destination.space_ref),
        signal,
        "Space unavailable"
      )
      if (space === null)
        throw toolRefusal(`No active Space ${destination.space_ref}`, "Space not found")
      return { kind: "space", space_id: space.space_id }
    }
  }
}

type SessionMiss = "other_space" | "archived" | "unknown"
type ChatVerb = "message" | "change" | "open"

const runStore = <A>(effect: Effect.Effect<A, SessionStoreError>, signal: AbortSignal) =>
  runSessionStore(effect, signal, "Session unavailable")
const applyStore = <A>(
  effects: CallEffects,
  effect: Effect.Effect<A, SessionStoreError>,
  signal: AbortSignal
) => applySessionStore(effects, effect, signal, "Session unavailable")
const runQuery = <A>(effect: Effect.Effect<A, SessionQueryFailure>, signal: AbortSignal) =>
  runSessionQuery(effect, signal, "Session unavailable")

const actionMiss = (
  sessionRef: string,
  miss: Exclude<SessionMiss, "unknown">,
  actor: Actor
): Refusal => {
  const read: Path = { kind: "tool", name: "session_read" }
  if (miss === "archived")
    return {
      what: `Chat ${sessionRef} was archived. It can still be read, but not changed, messaged or opened`,
      rule: "boundary",
      instead: [read]
    }
  return actor.kind === ACTOR.person
    ? {
        what: `Chat ${sessionRef} belongs to another Space. This chat can read it, open it, and send it a message (the user may have to approve it), but cannot change it; the user can, from that Space`,
        rule: "boundary",
        instead: [read, { kind: "ask_user" }]
      }
    : {
        what: `Chat ${sessionRef} belongs to another Space. This run can read it but cannot change, message or open it; only the user can, from their own chat`,
        rule: "boundary",
        instead: [read, ...refusalPath(actor)]
      }
}

const unreachableSession = (
  sessionRef: string,
  miss: SessionMiss,
  actor: Actor
): ToolExecutionError =>
  miss === "unknown"
    ? unknownSession(sessionRef)
    : refusalError(actionMiss(sessionRef, miss, actor))

const listOne = async (
  services: SessionActionToolServices,
  query: SessionListQuery,
  signal: AbortSignal
): Promise<SessionListEntry | undefined> =>
  (await runStore(services.store.list({ ...query, limit: 1 }), signal))[0]

const findSession = async (
  services: SessionActionToolServices,
  requestingSessionId: string,
  sessionRef: string,
  signal: AbortSignal
): Promise<SessionListEntry | undefined> => {
  const header = await runQuery(services.queries.loadHistoryHeader(requestingSessionId), signal)
  if (header === null)
    throw toolRefusal("The current Session no longer exists", "Session not found")
  return listOne(
    services,
    { scope: "all", ...(header.spaceId === null ? {} : { spaceId: header.spaceId }), sessionRef },
    signal
  )
}

interface ChatAccess {
  readonly run: ServerRunContext
  readonly tool: string
  readonly verb: ChatVerb
  readonly handed: boolean
}

const reachSession = async (
  services: SessionActionToolServices,
  access: ChatAccess,
  sessionRef: string,
  signal: AbortSignal
): Promise<{ readonly session: SessionListEntry; readonly otherSpace: boolean }> => {
  const here = await findSession(services, access.run.sessionId, sessionRef, signal)
  if (here !== undefined) return { session: here, otherSpace: false }
  const elsewhere = await listOne(services, { scope: "all", sessionRef }, signal)
  if (elsewhere !== undefined) return { session: elsewhere, otherSpace: true }
  const miss = await runQuery(
    services.queries.sessionIdForRef(sessionRef).pipe(
      Effect.flatMap((id) =>
        id === null ? Effect.succeed(null) : services.queries.loadHistoryHeader(id)
      ),
      Effect.map((header) => (header === null ? "unknown" : "archived"))
    ),
    signal
  )
  throw unreachableSession(sessionRef, miss, access.run.authority.actor)
}

const crossSpace = (access: ChatAccess, approved: boolean) =>
  boundaryReach(
    access.run.authority,
    { kind: "chat", verb: access.verb, other_space: true, handed: access.handed },
    { mode: access.run.approvalMode, approved }
  )

const resolveSession = async (
  services: SessionActionToolServices,
  access: ChatAccess & { readonly approval?: ToolApprovalContext | undefined },
  sessionRef: string,
  signal: AbortSignal
): Promise<SessionListEntry> => {
  const { session, otherSpace } = await reachSession(services, access, sessionRef, signal)
  if (!otherSpace) return session
  if (
    crossSpace(access, access.approval?.data?.["session_id"] === session.sessionId) ===
    VERDICT.allow
  )
    return session
  throw unreachableSession(sessionRef, "other_space", access.run.authority.actor)
}

const otherSpaceCard = async (
  services: SessionActionToolServices,
  ctx: ToolContext<ServerRunContext>,
  tool: "session_send_message" | "forward_message",
  sessionRef: string,
  handed: boolean,
  card: (target: { readonly name: string; readonly space: string }) => {
    readonly preview: string
    readonly presentation: Omit<ApprovalPresentationDraft, "fields">
  }
): Promise<ServerApprovalPrompt | undefined> => {
  const access = { run: ctx.run, tool, verb: "message", handed } as const
  const { session, otherSpace } = await reachSession(services, access, sessionRef, ctx.signal)
  if (!otherSpace) return undefined
  const reach = crossSpace(access, false)
  if (reach === VERDICT.deny)
    throw unreachableSession(sessionRef, "other_space", ctx.run.authority.actor)
  if (reach === VERDICT.allow) return undefined
  const name = session.name?.trim() || sessionRef
  const space = session.spaceName ?? "No Space"
  const { preview, presentation } = card({ name, space })
  return approvalCard({
    preview,
    ...presentation,
    fields: [
      ["To", name],
      ["Space", space]
    ],
    data: { reviewer: "user", session_id: session.sessionId }
  })
}

const deliverToSession = async (
  services: SessionActionToolServices,
  ctx: ToolContext<ServerRunContext>,
  tool: "session_send_message" | "forward_message",
  sessionRef: string,
  handed: boolean,
  request: (
    target: SessionListEntry
  ) => Omit<Parameters<ServerRunContext["sendMessage"]>[0], "sessionId">
): Promise<{ readonly target: SessionListEntry; readonly receipt: SentReceipt }> => {
  const target = await resolveSession(
    services,
    { run: ctx.run, tool, verb: "message", handed, approval: ctx.approval },
    sessionRef,
    ctx.signal
  )
  if (target.sessionId === ctx.run.sessionId)
    throw toolRefusal("A message cannot be delivered to the chat it comes from", "Same chat")
  const receipt = await ctx.run
    .sendMessage({ sessionId: target.sessionId, ...request(target), announce: true })
    .catch((cause: unknown) => {
      throw toolFault(
        errorMessage(cause, "The message could not be delivered"),
        "Message not delivered"
      )
    })
  return { target, receipt }
}

const sessionName = (name: string | undefined, fallback: string): string => name?.trim() || fallback

const sourceRef = (sessionRef: string, name: string | undefined) => ({
  provider: "arden" as const,
  kind: "session" as const,
  ref: sessionRef,
  title: sessionName(name, sessionRef)
})

export const makeSessionActionTools = (
  services: SessionActionToolServices
): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "session_send_message",
    summary: "Sends a message to another chat.",
    discovery: { group: "sessions" },
    description:
      "Deliver one self-contained message to another active Session by exact session_ref. It reads there as your handoff from this chat, under a link to this chat; name chats by their titles, never by session_ref. A running target receives it at the next model-step boundary; an idle target starts a new run. Returns immediately. Asks by default.",
    parameters: params({
      session_ref: SessionRefSchema,
      message: trimText(20_000, "Self-contained message to deliver to the target Session.")
    }),
    metadata: sessionWriteMeta({
      display: [{ fact: "result", value: "chat_sent" }],
      display_name: "Send Message",
      action: "execute",
      approval_preview: "Send a message to another chat.",
      presentation: "conversation",
      destructive: true,
      open_world: true,
      idempotent: false,
      default_approval: "ask",
      requirement: "boundary"
    }),
    approvalPrompt: (input) => ({
      presentation: approvalPresentation({
        title: "Send this message?",
        fields: [["To", input.session_ref]],
        body: { label: "Message", text: input.message }
      })
    }),
    approvalRequirement: (input, ctx) =>
      otherSpaceCard(services, ctx, "session_send_message", input.session_ref, false, (target) => ({
        preview: `Send a message to ${target.name} on another Space`,
        presentation: {
          title: "Send this message to a chat on another Space?",
          body: { label: "Message", text: input.message }
        }
      })),
    execute: async (input, ctx, effects) => {
      const source = await runQuery(
        services.queries.loadHistoryHeader(ctx.run.sessionId),
        ctx.signal
      )
      if (source === null)
        throw toolFault("This chat's identity is unavailable", "Session unavailable")
      const { target, receipt } = await recordApplied(
        effects,
        deliverToSession(services, ctx, "session_send_message", input.session_ref, false, (to) =>
          chatHandoff({
            source,
            targetRef: to.publicRef,
            message: input.message,
            clientId: `session-send:${ctx.run.runId}:${ctx.toolCallId}`,
            toolCallId: ctx.toolCallId
          })
        )
      )
      const ref = sourceRef(input.session_ref, target.name)
      const name = sessionName(target.name, input.session_ref)
      return {
        result: `Delivered to ${name} (${input.session_ref}). The reply appears in that Session.`,
        preview: `Sent to ${name}`,
        data: { session_ref: input.session_ref, status: receipt.status, source_refs: [ref] },
        host: { source_refs: [ref], ...appliedReceipt(ctx, chatTarget(target, name)) }
      }
    }
  }),
  defineServerTool({
    name: "forward_message",
    summary: "Forwards what you handed over into the chat it belongs to.",
    discovery: { group: "sessions" },
    description:
      "Forward this chat's first message, unchanged, into the chat it belongs to, by exact session_ref from session_list: a capture the user handed over (screenshot and note) arrives there as the user's own message, and that chat answers it; this chat closes once your answer ends. Only in a chat made to route what the user handed over; the chat may be on any Space.",
    parameters: params({
      session_ref: SessionRefSchema.annotate({
        description: "Exact session_ref of the chat this capture belongs to, from session_list."
      })
    }),
    metadata: sessionWriteMeta({
      display_name: "Forward Message",
      approval_preview: "Forward the user's message into another chat.",
      destructive: false,
      default_approval: "approve",
      requirement: "boundary"
    }),
    approvalRequirement: async (input, ctx) => {
      const capture = await runQuery(services.queries.loadCapture(ctx.run.sessionId), ctx.signal)
      return otherSpaceCard(
        services,
        ctx,
        "forward_message",
        input.session_ref,
        capture !== undefined && capture.forwarded === undefined,
        (target) => ({
          preview: `Forward this to ${target.name} on another Space`,
          presentation: {
            title: "Forward this to a chat on another Space?",
            approve_label: "Forward"
          }
        })
      )
    },
    execute: async (input, ctx, effects) => {
      const current = await runQuery(services.queries.load(ctx.run.sessionId), ctx.signal)
      const capture = current === null ? undefined : readCapture(current.metadata)
      const handed = current === null ? undefined : handedCapture(current.messages)
      if (capture === undefined || handed === undefined || handed.images.length === 0)
        throw toolRefusal(
          "forward_message works only in a chat made to route what the user handed over",
          "Nothing to forward"
        )
      const clientId = `capture:${ctx.run.sessionId}`
      const { target } = await recordApplied(
        effects,
        deliverToSession(
          services,
          ctx,
          "forward_message",
          input.session_ref,
          capture.forwarded === undefined,
          () => ({ clientId, message: handed.note, images: handed.images })
        )
      )
      const name = sessionName(target.name, input.session_ref)
      const forwarded = {
        session_id: target.sessionId,
        session_ref: input.session_ref,
        name,
        client_id: clientId
      }
      await applyStore(
        effects,
        services.store.saveCaptureForward(ctx.run.sessionId, forwarded),
        ctx.signal
      )
      await runStore(
        services.store.archiveWhenIdle(ctx.run.sessionId, {
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId
        }),
        ctx.signal
      )
      const ref = sourceRef(input.session_ref, target.name)
      return {
        result: `Forwarded into ${name} (${input.session_ref}); that chat answers it. End with one sentence for the user: what it is and that it went to ${name}.`,
        preview: `Forwarded to ${name}`,
        data: { forwarded, source_refs: [ref] },
        host: { source_refs: [ref], ...appliedReceipt(ctx, chatTarget(target, name)) }
      }
    }
  }),
  defineServerTool({
    name: "session_rename",
    summary: "Renames a chat.",
    discovery: { group: "sessions" },
    description: "Rename one active Session by exact session_ref. The sidebar updates durably.",
    parameters: params({
      session_ref: SessionRefSchema,
      name: trimText(120, "New short human-readable Session name.")
    }),
    metadata: sessionWriteMeta({
      display_name: "Rename Chat",
      approval_preview: "Rename a chat.",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const target = await resolveSession(
        services,
        { run: ctx.run, tool: "session_rename", verb: "change", handed: false },
        input.session_ref,
        ctx.signal
      )
      const renamed = await applyStore(
        effects,
        services.store.rename(target.sessionId, input.name, {
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId
        }),
        ctx.signal
      )
      if (renamed === undefined)
        throw toolFault(
          `Session ${input.session_ref} disappeared before rename`,
          "Session not found"
        )
      const ref = sourceRef(input.session_ref, input.name)
      return {
        result: `Renamed ${input.session_ref}: ${target.name?.trim() || "(untitled)"} → ${input.name}.`,
        preview: `Renamed to ${input.name}`,
        data: { session_ref: input.session_ref, name: input.name, source_refs: [ref] },
        host: { source_refs: [ref] }
      }
    }
  }),
  defineServerTool({
    name: "session_archive",
    summary: "Archives chats.",
    discovery: { group: "sessions" },
    description:
      "Archive active Sessions by exact session_ref. Inside a Space, only that Space's chats can be archived; others are reported as not found. The current Session is archived once this turn and its agents finish, unless the user writes to it first. Skipped and reported: a Session with a live run, and this chat when archiving it would delete its Automations. Every requested ref is reported; restore from Settings → Archive.",
    parameters: params({
      session_refs: Schema.Array(SessionRefSchema)
        .check(Schema.isMinLength(1), Schema.isMaxLength(50))
        .annotate({ description: "One to 50 exact session_ref values from session_list." })
    }),
    metadata: sessionWriteMeta({
      display_name: "Archive Chats",
      approval_preview: "Archive chats.",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const requested = [...new Set(input.session_refs)]
      const lines: Array<string> = []
      const mutation = { runId: ctx.run.runId, toolCallId: ctx.toolCallId }
      let archived = 0
      let current = false
      for (const sessionRef of requested) {
        const target = await findSession(services, ctx.run.sessionId, sessionRef, ctx.signal)
        if (target === undefined) {
          lines.push(`- ${sessionRef} · skipped — not active or not found`)
          continue
        }
        const name = target.name?.trim() || "(untitled)"
        if (target.sessionId === ctx.run.sessionId) {
          const wish = await applyStore(
            effects,
            services.store.archiveWhenIdle(target.sessionId, mutation),
            ctx.signal
          )
          current = wish.kind === ARCHIVE_WHEN_IDLE.kept
          if (wish.kind === ARCHIVE_WHEN_IDLE.kept)
            lines.push(`- ${sessionRef} · archives when this turn and its agents finish — ${name}`)
          else if (wish.kind === ARCHIVE_WHEN_IDLE.automations)
            lines.push(
              `- ${sessionRef} · skipped — archiving would delete its Automations (${wish.names.join(", ")}); ask the user first`
            )
          else lines.push(`- ${sessionRef} · skipped — Session changed`)
          continue
        }
        if (target.activeRun !== undefined) {
          lines.push(`- ${sessionRef} · skipped — live run in progress`)
          continue
        }
        if (
          !(await applyStore(
            effects,
            services.store.archive(target.sessionId, mutation),
            ctx.signal
          ))
        ) {
          lines.push(`- ${sessionRef} · skipped — Session changed`)
          continue
        }
        archived += 1
        lines.push(`- ${sessionRef} · archived — ${name}`)
      }
      const summary = `Archived ${archived} of ${requested.length}.`
      let preview: string
      if (!current) preview = archived === 0 ? "Nothing archived" : summary
      else
        preview =
          archived === 0 ? "Archives this chat when done" : `${summary} This chat when done.`
      return {
        result: [
          summary,
          ...(current
            ? [
                "This chat is archived when this turn and its agents finish; a new message from the user keeps it open."
              ]
            : []),
          "Restore them from Settings → Archive.",
          ...lines
        ].join("\n"),
        preview,
        data: { archived, requested: requested.length, archives_when_done: current }
      }
    }
  }),
  defineServerTool({
    name: "app_open",
    summary: "Opens a place in Arden for you.",
    discovery: { group: "arden_settings" },
    description:
      "Offer or open a current Arden destination: Home, Session, Settings, Automation, Task, Memory, or Space. mode offer (default) shows a card the user may open; mode open moves the user now and is only for when they asked to be taken there. For Settings pointers in answers, prefer an inline markdown link ([Label](arden:settings/<tab>/<target>)) in your reply instead of calling app_open with mode offer. References are validated before one durable navigation request is emitted. Do not open Settings after capability_propose; its inline connection choice owns that decision.",
    parameters: params({
      destination: ToolDestinationSchema,
      label: trimText(
        160,
        "Short imperative label shown to the user, such as 'Open the Ops Space'."
      ),
      mode: opt(
        enc(
          Schema.Literals(["offer", "open"]),
          "offer (default): a card in chat the user may open. open: move the user there now; only when they asked to be taken there."
        )
      )
    }),
    metadata: sessionWriteMeta({
      display_name: "Open in Arden",
      approval_preview: "Open a place in Arden.",
      source: "_app",
      presentation: "conversation",
      concurrency_group: "app_navigation",
      destructive: false,
      idempotent: false
    }),
    execute: async (input, ctx, effects) => {
      if (input.destination.kind === APP_DESTINATION.settings) {
        const prior = await runEffect(
          services.executions
            .priorResults({ sessionId: ctx.run.sessionId, toolName: "capability_propose" })
            .pipe(Effect.catch(() => Effect.succeed([]))),
          ctx.signal
        )
        const pending = prior.some(
          (r) =>
            r.runId === ctx.run.runId &&
            Array.isArray(r.data["candidates"]) &&
            r.data["candidates"].length > 0
        )
        if (pending) {
          effects.unchanged()
          return {
            result:
              "The connection choice is already visible in chat. Wait for the user to choose it.",
            preview: "Choice pending in chat",
            data: { opened: false, reason: "connection_choice_pending" }
          }
        }
      }
      const destination = await resolveDestination(
        services,
        input.destination,
        async (sessionRef) =>
          (
            await resolveSession(
              services,
              { run: ctx.run, tool: "app_open", verb: "open", handed: false },
              sessionRef,
              ctx.signal
            )
          ).sessionId,
        ctx.signal
      )
      const mode = input.mode ?? "offer"
      const event: NavigationRequestedEvent = {
        type: "navigation_requested",
        origin_session_id: ctx.run.sessionId,
        destination,
        label: input.label,
        mode,
        asked_by: { kind: NAVIGATION_ASKED_BY.tool_call, tool_call_id: ctx.toolCallId }
      }
      await applyTool(
        effects,
        services.events.appendEvent(event),
        ctx.signal,
        "App request unavailable"
      )
      const normalizedDestination: ToolDestination =
        input.destination.kind === APP_DESTINATION.settings &&
        input.destination.target !== undefined
          ? {
              kind: "settings",
              tab: settingsTargetMeta(input.destination.target).tab,
              target: input.destination.target
            }
          : input.destination
      return {
        result:
          mode === "open"
            ? `Asked Arden to open: ${input.label}.`
            : `Offered in chat: ${input.label}. The user opens it if they want to.`,
        preview: input.label,
        data: { navigation: { destination: normalizedDestination, label: input.label } },
        host: appliedReceipt(ctx, placeResource(normalizedDestination, input.label))
      }
    }
  })
]

export const chatHandoff = (input: {
  readonly source: Pick<SessionHistoryHeader, "sessionId" | "publicRef" | "name">
  readonly targetRef: string
  readonly message: string
  readonly clientId: string
  readonly toolCallId: string
}): Omit<ChatRunnerSendMessageRequest, "sessionId"> => {
  const name = input.source.name?.trim()
  return {
    clientId: input.clientId,
    message: input.message,
    sender: {
      kind: INTERACTION_KIND.message,
      from: {
        source: INTERACTION_SOURCE.agent,
        id: input.source.publicRef,
        ...(name ? { name } : {})
      },
      to: { source: INTERACTION_SOURCE.agent, id: input.targetRef },
      caused_by: { type: "tool_call", id: input.toolCallId }
    },
    fromChat: { sessionId: input.source.sessionId, sessionRef: input.source.publicRef }
  }
}

export const sessionActionTools = Effect.gen(function* () {
  return makeSessionActionTools({
    store: yield* SessionStore,
    queries: yield* SessionQueries,
    automations: yield* AutomationCatalog,
    spaces: yield* SpaceStore,
    work: yield* WorkStore,
    wiki: yield* Wiki,
    events: yield* SessionLifecycleEvents,
    executions: yield* ToolExecutionStore
  })
})
