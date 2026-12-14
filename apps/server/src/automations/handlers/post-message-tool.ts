import { createTool, createToolset, ToolExecutionError, type Toolset } from "@arden-hq/loop"
import {
  findLeakedArdenIds,
  linkBareArdenRefs,
  proseLinkViolationMessage
} from "@arden-hq/protocol/destinations"
import { SPACE_KIND, SPACE_PROACTIVITY, type SpaceProactivity } from "@arden-hq/protocol/spaces"
import { Effect, Schema } from "effect"
import { TOOL_DISPLAY_TITLE } from "../../execution/tool-call-presentation.js"
import { mergeToolsets } from "../../execution/toolset-middleware.js"
import type { HandlerToolName } from "../../persistence/automations/queue.js"
import {
  connectionItemRefToken,
  connectionItemToken
} from "../../persistence/connections/item-ref.js"
import {
  POST_TASK_BRIEF_MAX,
  POST_TASK_TITLE_MAX,
  POST_TEXT_MAX,
  PostTaskSchema,
  PostTextSchema,
  type PostTask
} from "../../persistence/posts/model.js"
import { spaceChoices } from "../../persistence/spaces/store.js"
import type { SystemHandlerToolServices } from "../runner.js"

export const POST_MESSAGE_TOOL = "post_message" satisfies HandlerToolName
export const PREPARE_PRIVATELY_TOOL = "prepare_privately" satisfies HandlerToolName

const ItemRefsField = Schema.Array(Schema.NonEmptyString)
  .annotate({
    description:
      "Exact item refs from this batch (the item=... values shown on each event) that this action covers. Include when making multiple calls in a batch, or in a mixed batch with both items and upcoming calendar events (pass [] for a non-item event)."
  })
  .pipe(Schema.optionalKey)

const PostMessageInputSchema = Schema.Struct({
  space_ref: Schema.NonEmptyString.annotate({
    description: "The exact Space ref from space_list."
  }).pipe(Schema.optionalKey),
  text: Schema.String.check(Schema.isMaxLength(POST_TEXT_MAX))
    .annotate({
      description:
        "The message, in Markdown. Cite chats, Tasks, and external sources as clickable Markdown links ([Title](arden:...) or [Title](https://...)), never bare arden: text or raw IDs."
    })
    .pipe(Schema.decodeTo(PostTextSchema)),
  draft_refs: Schema.Array(Schema.NonEmptyString)
    .annotate({
      description:
        "Optional draft_ref values returned by email_compose in this run to share as editable draft cards alongside this post (Prepare or Act Spaces only)."
    })
    .pipe(Schema.optionalKey),
  task: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(POST_TASK_TITLE_MAX))
      .annotate({ description: "A short name for the work." })
      .pipe(Schema.decodeTo(PostTaskSchema.fields.title)),
    brief: Schema.String.check(Schema.isMaxLength(POST_TASK_BRIEF_MAX))
      .annotate({ description: "What Arden should do, and what it needs for it." })
      .pipe(Schema.decodeTo(PostTaskSchema.fields.brief))
  })
    .annotate({ description: "Tracked Task Arden should pursue (Act Spaces only)." })
    .pipe(Schema.optionalKey),
  item_refs: ItemRefsField
})
export type PostMessageInput = typeof PostMessageInputSchema.Type

export const StoredPostMessageResultSchema = Schema.Struct({
  space_id: Schema.NonEmptyString.pipe(Schema.optionalKey),
  ...PostMessageInputSchema.fields
})

const PreparePrivatelyInputSchema = Schema.Struct({
  space_ref: Schema.NonEmptyString.annotate({
    description: "The exact Space ref from space_list."
  }).pipe(Schema.optionalKey),
  title: Schema.String.check(Schema.isMaxLength(POST_TASK_TITLE_MAX))
    .annotate({ description: "A short name for the private background preparation." })
    .pipe(Schema.decodeTo(PostTaskSchema.fields.title)),
  brief: Schema.String.check(Schema.isMaxLength(POST_TASK_BRIEF_MAX))
    .annotate({
      description:
        "Concrete read-only investigation or editable reply draft Arden should prepare in the destination Space before deciding whether to publish once."
    })
    .pipe(Schema.decodeTo(PostTaskSchema.fields.brief)),
  context_note: Schema.String.check(Schema.isMaxLength(POST_TEXT_MAX))
    .annotate({
      description:
        "Concise summary of the triggering event or signal so the Space-scoped prep worker knows what happened without posting to the user first."
    })
    .pipe(Schema.decodeTo(PostTextSchema)),
  item_refs: ItemRefsField
})

export const StoredPreparePrivatelyResultSchema = Schema.Struct({
  space_id: Schema.NonEmptyString.pipe(Schema.optionalKey),
  ...PreparePrivatelyInputSchema.fields
})

const batchItemChoices = (
  batchItems: ReadonlyArray<{ readonly itemId: string; readonly ref: string }>
): string =>
  batchItems.length === 0
    ? "This run has no batch item refs."
    : `Valid item_refs for this batch: ${batchItems.map((item) => item.ref).join(", ")}.`

const sanitizeText = (value: string, label: string, max: number): string => {
  const linked = linkBareArdenRefs(value, () => undefined)
  const leaked = findLeakedArdenIds(linked)
  if (leaked.length > 0)
    throw new ToolExecutionError(proseLinkViolationMessage(leaked), {
      preview: `Raw internal ID in ${label}`,
      retryable: false
    })
  if (linked.length > max)
    throw new ToolExecutionError(
      `${label} is ${linked.length} characters after formatting links, which exceeds the ${max}-character limit. Shorten it and retry.`,
      {
        preview: `${label} too long after linking`,
        retryable: false
      }
    )
  return linked
}

const sanitizePostBrief = (value: PostTask, kind: "prep" | "task"): PostTask => {
  const label = kind === "prep" ? "prep" : "task"
  const titleLeaked = findLeakedArdenIds(value.title)
  if (titleLeaked.length > 0)
    throw new ToolExecutionError(proseLinkViolationMessage(titleLeaked), {
      preview: `Raw internal ID in ${label} title`,
      retryable: false
    })
  const brief = sanitizeText(
    value.brief,
    `${kind === "prep" ? "Prep" : "Task"} brief`,
    POST_TASK_BRIEF_MAX
  )
  return brief === value.brief ? value : { ...value, brief }
}

const validateBatchItemRefs = (
  itemRefs: ReadonlyArray<string> | undefined,
  services: Pick<SystemHandlerToolServices, "batchItems" | "hasNonItemEvents">
): void => {
  if (itemRefs === undefined && services.batchItems.length > 0 && services.hasNonItemEvents) {
    throw new ToolExecutionError(
      `This batch mixes items and non-item events (such as upcoming calendar events). Pass item_refs with exact item=... refs for item actions, or item_refs: [] for a non-item event. ${batchItemChoices(services.batchItems)}`,
      {
        preview: "Missing item_refs in mixed batch",
        retryable: true
      }
    )
  }
  if (itemRefs === undefined) return
  if (itemRefs.length === 0 && services.batchItems.length > 0 && !services.hasNonItemEvents)
    throw new ToolExecutionError(
      `item_refs cannot be empty. ${batchItemChoices(services.batchItems)}`,
      {
        preview: "Empty item_refs",
        retryable: true
      }
    )
  const knownTokens = new Set(services.batchItems.map((item) => connectionItemToken(item.itemId)))
  const unknown = itemRefs.filter((ref) => {
    const token = connectionItemRefToken(ref)
    return token === undefined || !knownTokens.has(token)
  })
  if (unknown.length > 0)
    throw new ToolExecutionError(
      `Unknown item_refs: ${unknown.map((ref) => JSON.stringify(ref)).join(", ")}. ${batchItemChoices(services.batchItems)}`,
      {
        preview: "Unknown item ref",
        retryable: true
      }
    )
}

const resolveDestinationSpace = async (
  services: Pick<SystemHandlerToolServices, "spaces">,
  spaceRef: string | undefined
): Promise<{
  readonly spaceId: string | undefined
  readonly proactivity: SpaceProactivity | undefined
}> => {
  if (spaceRef !== undefined) {
    const space = await Effect.runPromise(services.spaces.getByRef(spaceRef))
    if (space === null) {
      const active = await Effect.runPromise(services.spaces.list())
      throw new ToolExecutionError(
        `Unknown or archived space_ref "${spaceRef}". ${spaceChoices(active)} Leave space_ref out to target Main Space.`,
        {
          preview: "Unknown Space ref",
          retryable: true
        }
      )
    }
    return { spaceId: space.space_id, proactivity: space.proactivity }
  }
  const active = await Effect.runPromise(services.spaces.list())
  const mainSpace = active.find((space) => space.kind === SPACE_KIND.main)
  return { spaceId: mainSpace?.space_id, proactivity: mainSpace?.proactivity }
}

const WHOLE_BATCH_KEY = "*"
const NON_ITEM_KEY = "__non_item__"

const signalKeysFor = (itemRefs: ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  if (itemRefs === undefined) return [WHOLE_BATCH_KEY]
  if (itemRefs.length === 0) return [NON_ITEM_KEY]
  return itemRefs.map((ref) => connectionItemRefToken(ref) ?? ref)
}

export interface PostActionLimits {
  readonly maxPosts: number
  readonly onePerSpace: boolean
}

export interface PostActionTracker {
  readonly checkAndRecord: (input: {
    readonly spaceKey: string
    readonly itemRefs: ReadonlyArray<string> | undefined
    readonly draftRefs?: ReadonlyArray<string> | undefined
  }) => string | undefined
}

export const makePostActionTracker = (limits?: PostActionLimits): PostActionTracker => {
  const touchedSpaceSignals = new Map<string, Set<string>>()
  const usedDraftRefs = new Set<string>()
  let actionCount = 0

  const checkAndRecord = (input: {
    readonly spaceKey: string
    readonly itemRefs: ReadonlyArray<string> | undefined
    readonly draftRefs?: ReadonlyArray<string> | undefined
  }): string | undefined => {
    if (limits !== undefined && actionCount >= limits.maxPosts) {
      return `This run already surfaced or queued ${actionCount} Space actions (maximum ${limits.maxPosts}). Stop and finish the run.`
    }
    if (limits?.onePerSpace === true && touchedSpaceSignals.has(input.spaceKey)) {
      return "This run already targeted that Space. Surface or prepare at most once per Space in a run."
    }
    const signalKeys = signalKeysFor(input.itemRefs)
    const existing = touchedSpaceSignals.get(input.spaceKey)
    if (
      existing !== undefined &&
      (existing.has(WHOLE_BATCH_KEY) ||
        signalKeys.includes(WHOLE_BATCH_KEY) ||
        signalKeys.some((key) => existing.has(key)))
    ) {
      return "This run already posted or queued private preparation for this Space and item. Choose either post_message or prepare_privately per signal, not both."
    }
    if (input.draftRefs !== undefined) {
      const reused = input.draftRefs.filter((ref) => usedDraftRefs.has(ref))
      if (reused.length > 0) {
        return `draft_refs already attached to another post in this run: ${reused.map((ref) => JSON.stringify(ref)).join(", ")}.`
      }
    }
    actionCount += 1
    const set = existing ?? new Set<string>()
    for (const key of signalKeys) set.add(key)
    touchedSpaceSignals.set(input.spaceKey, set)
    if (input.draftRefs !== undefined) {
      for (const ref of input.draftRefs) usedDraftRefs.add(ref)
    }
    return undefined
  }

  return { checkAndRecord }
}

const makePostTools = (services: SystemHandlerToolServices, limits?: PostActionLimits) => {
  const tracker = makePostActionTracker(limits)

  const postTool = createTool({
    name: POST_MESSAGE_TOOL,
    description:
      "Post one message immediately to a Space's chat. Say what matters, why now, and what to do next in two or three sentences, with clickable links to sources. Leave space_ref out if no Space fits. For Prepare Spaces, omit task (never create Tasks); if you already drafted an editable reply with email_compose, pass its draft_ref in draft_refs so the message and draft land together once. If deeper Space-scoped read-only prep is needed before deciding whether to interrupt the user, use prepare_privately instead of post_message. For Act Spaces, pass task only for tracked ongoing work. For Notify Spaces, pass text only.",
    parameters: Schema.toStandardSchemaV1(PostMessageInputSchema),
    metadata: {
      display_name: "Post a message",
      kind: "tool",
      action: "write",
      source: "_events",
      changes_state: false,
      concurrency_group: null,
      destructive: false,
      default_approval: "approve",
      internal_catalog: true
    },
    execute: async (input) => {
      const { spaceId, proactivity } = await resolveDestinationSpace(services, input.space_ref)
      const spaceKey = spaceId ?? "main"
      validateBatchItemRefs(input.item_refs, services)
      if (
        proactivity === SPACE_PROACTIVITY.notify &&
        (input.task !== undefined ||
          (input.draft_refs !== undefined && input.draft_refs.length > 0))
      )
        throw new ToolExecutionError(
          "This Space is in Notify mode. Omit task and draft_refs and post only text.",
          {
            preview: "Notify Space posts text only",
            retryable: true
          }
        )
      if (proactivity === SPACE_PROACTIVITY.prepare && input.task !== undefined)
        throw new ToolExecutionError(
          "This Space is in Prepare mode, not Act. Omit task; attach draft_refs from email_compose or use prepare_privately for deeper Space-scoped prep.",
          {
            preview: "Prepare Space cannot create Tasks",
            retryable: true
          }
        )
      if (
        input.draft_refs !== undefined &&
        input.draft_refs.length > 0 &&
        services.listRunDrafts !== undefined
      ) {
        const valid = new Set(await Effect.runPromise(services.listRunDrafts()))
        const unknown = input.draft_refs.filter((ref) => !valid.has(ref))
        if (unknown.length > 0) {
          throw new ToolExecutionError(
            `Unknown or unavailable draft_refs: ${unknown.map((ref) => JSON.stringify(ref)).join(", ")}. Pass only draft_ref values returned by email_compose in this run.`,
            {
              preview: "Unknown draft ref",
              retryable: true
            }
          )
        }
      }
      const text = sanitizeText(input.text, "Message", POST_TEXT_MAX)
      const task = input.task === undefined ? undefined : sanitizePostBrief(input.task, "task")
      const budgetError = tracker.checkAndRecord({
        spaceKey,
        itemRefs: input.item_refs,
        draftRefs: input.draft_refs
      })
      if (budgetError !== undefined) {
        throw new ToolExecutionError(budgetError, {
          preview: "Post limit or duplicate action",
          retryable: false
        })
      }
      const normalized = {
        ...input,
        ...(spaceId === undefined ? {} : { space_id: spaceId }),
        text,
        ...(task === undefined ? {} : { task })
      }
      return {
        result: JSON.stringify(normalized),
        preview: "Message ready",
        data: { post: normalized }
      }
    }
  })

  const prepareTool = createTool({
    name: PREPARE_PRIVATELY_TOOL,
    description:
      "Queue silent, read-only background preparation inside a Prepare or Act Space WITHOUT posting to the user yet. Use when Space Memory, prior chats, or connected readable sources can independently add concrete context or an editable reply card, and Arden should investigate quietly first and publish ONCE only if something genuinely useful is ready (or stay completely silent otherwise). Never creates a Task and never asks the user. Rejected on Notify Spaces.",
    parameters: Schema.toStandardSchemaV1(PreparePrivatelyInputSchema),
    metadata: {
      display_name: "Prepare privately",
      kind: "tool",
      action: "write",
      source: "_events",
      changes_state: false,
      concurrency_group: null,
      destructive: false,
      default_approval: "approve",
      internal_catalog: true
    },
    execute: async (input) => {
      const { spaceId, proactivity } = await resolveDestinationSpace(services, input.space_ref)
      const spaceKey = spaceId ?? "main"
      validateBatchItemRefs(input.item_refs, services)
      if (proactivity === SPACE_PROACTIVITY.notify)
        throw new ToolExecutionError(
          "This Space is in Notify mode. Use post_message with text only if worth alerting, or call report with no_change.",
          {
            preview: "Notify Space cannot prepare",
            retryable: true
          }
        )
      const brief = sanitizePostBrief({ title: input.title, brief: input.brief }, "prep")
      const contextNote = sanitizeText(input.context_note, "Context note", POST_TEXT_MAX)
      const budgetError = tracker.checkAndRecord({
        spaceKey,
        itemRefs: input.item_refs
      })
      if (budgetError !== undefined) {
        throw new ToolExecutionError(budgetError, {
          preview: "Prep limit or duplicate action",
          retryable: false
        })
      }
      const normalized = {
        ...input,
        ...(spaceId === undefined ? {} : { space_id: spaceId }),
        title: brief.title,
        brief: brief.brief,
        context_note: contextNote
      }
      return {
        result: JSON.stringify(normalized),
        preview: "Private preparation queued",
        data: { prep: normalized }
      }
    }
  })

  return [postTool, prepareTool]
}

export const makeWithPostMessageTool =
  (limits?: PostActionLimits): ((base: Toolset, services: SystemHandlerToolServices) => Toolset) =>
  (base: Toolset, services: SystemHandlerToolServices): Toolset => {
    const bindPostToolset = createToolset(makePostTools(services, limits), {
      toJsonSchema: (schema: Schema.Constraint): Record<string, unknown> =>
        Schema.toJsonSchemaDocument(schema).schema,
      displayTitle: TOOL_DISPLAY_TITLE
    })
    return mergeToolsets(base, {
      toolset: bindPostToolset(undefined),
      names: new Set([POST_MESSAGE_TOOL, PREPARE_PRIVATELY_TOOL])
    })
  }

export const resolvePostItemIds = (
  itemRefs: ReadonlyArray<string> | undefined,
  batchItemIds: ReadonlyArray<string>,
  totalCalls: number,
  hasNonItemEvents: boolean
):
  | { readonly ok: true; readonly itemIds: ReadonlyArray<string> }
  | { readonly ok: false; readonly error: string } => {
  if (itemRefs !== undefined) {
    if (itemRefs.length === 0) {
      return hasNonItemEvents || batchItemIds.length === 0
        ? { ok: true, itemIds: [] }
        : { ok: false, error: "post_message received an empty item_refs list" }
    }
    const byToken = new Map(batchItemIds.map((id) => [connectionItemToken(id), id]))
    const resolved: Array<string> = []
    const unknown: Array<string> = []
    for (const ref of itemRefs) {
      const token = connectionItemRefToken(ref)
      const id = token === undefined ? undefined : byToken.get(token)
      if (id === undefined) unknown.push(ref)
      else if (!resolved.includes(id)) resolved.push(id)
    }
    if (unknown.length > 0)
      return {
        ok: false,
        error: `post_message referenced unknown item_refs: ${unknown.join(", ")}`
      }
    return { ok: true, itemIds: resolved }
  }
  if (batchItemIds.length > 0 && hasNonItemEvents)
    return {
      ok: false,
      error:
        "In a mixed batch with both items and non-item events, each call must pass item_refs (exact item refs, or [] for a non-item event)"
    }
  if (totalCalls > 1 && batchItemIds.length > 0)
    return {
      ok: false,
      error: "Multiple calls in one run must each include item_refs from the batch"
    }
  return { ok: true, itemIds: batchItemIds }
}
