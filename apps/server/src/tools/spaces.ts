import { countOf, quoted } from "@arden-hq/std/count"
import type { ToolContext, ToolExecutionError } from "@arden-hq/loop"
import {
  SpaceInstructionsTextSchema,
  SpaceNameSchema,
  SpaceProactivitySchema
} from "@arden-hq/protocol/effect/spaces"
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS_INPUT,
  type SpaceChange
} from "@arden-hq/protocol/spaces"
import { TASK_ACTIVITY, TASK_STATUS } from "@arden-hq/protocol/spaces/work"
import { Effect, Schema } from "effect"
import { boundary, VERDICT } from "../execution/decide.js"
import { RUN_CAPABILITY } from "../execution/policy.js"
import { STORE_REASON } from "../persistence/errors.js"
import { runMayAct } from "../persistence/runs/liveness.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import {
  SPACE_DETAIL_VIEW,
  SpaceStore,
  SpaceStoreError,
  archiveRefusal,
  spaceChoices,
  type PersistedSpace,
  type SpaceDetailRecord
} from "../persistence/spaces/store.js"
import { activityWords } from "../persistence/work/public.js"
import { taskFileHref, taskFileRef, WorkStore } from "../persistence/work/store.js"
import { taskWorkingContext } from "./task-working-context.js"
import { Wiki } from "../wiki/service.js"
import { createSpaceWithPage } from "../wiki/space-page.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { refusalError } from "./refusal.js"
import { observedKey, type ServerRunContext } from "./run-context.js"
import { namedLink, taskHandle, taskUrl } from "./task-handle.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalCard,
  nonEmptyField,
  opt,
  optDesc,
  optStr,
  params,
  readToolMeta,
  runEffect,
  runTool,
  writeToolMeta
} from "./tool-kit.js"

interface SpaceToolServices {
  readonly spaces: SpaceStore["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly work: WorkStore["Service"]
}

const spaceFailure = (error: SpaceStoreError): ToolExecutionError =>
  error.reason === STORE_REASON.conflict
    ? toolRefusal(error.message, "Space changed")
    : toolFailure(error, "Space unavailable")

export const noSpace = async (
  services: { readonly spaces: SpaceStore["Service"] },
  requestedSpaceRef: string | undefined,
  signal: AbortSignal
): Promise<ToolExecutionError> => {
  const spaces = await runTool(services.spaces.list(), signal, spaceFailure)
  return toolRefusal(
    `${
      requestedSpaceRef === undefined
        ? "This Automation chat is in no Space, so name the Space."
        : `No active Space has space_ref '${requestedSpaceRef}'.`
    } ${spaceChoices(spaces)}`,
    requestedSpaceRef === undefined ? "Space required" : "Space not found"
  )
}

export const spaceOfRef = async (
  services: { readonly spaces: SpaceStore["Service"] },
  spaceRef: string,
  signal: AbortSignal
): Promise<PersistedSpace> => {
  const space = await runTool(services.spaces.getByRef(spaceRef), signal, spaceFailure)
  if (space === null) throw await noSpace(services, spaceRef, signal)
  return space
}

export const chatSpaceIdOf = async (
  sessions: SessionQueries["Service"],
  sessionId: string,
  signal: AbortSignal
): Promise<string | undefined> => {
  const header = await runTool(sessions.loadHistoryHeader(sessionId), signal, (cause) =>
    toolFailure(
      { reason: cause.reason, message: `Could not resolve the current Space: ${cause.message}` },
      "Space unavailable"
    )
  )
  return header?.spaceId ?? undefined
}

const resolveSpace = async (
  services: Pick<SpaceToolServices, "spaces" | "sessions">,
  run: ServerRunContext,
  requestedSpaceRef: string | undefined,
  signal: AbortSignal
): Promise<PersistedSpace> => {
  if (run.policy.capabilities.includes(RUN_CAPABILITY.prep)) {
    const spaceId = await chatSpaceIdOf(services.sessions, run.sessionId, signal)
    if (spaceId === undefined) {
      throw toolRefusal(
        "Background preparation can only inspect its own Space.",
        "Space access denied"
      )
    }
    const ownSpace = await runTool(services.spaces.get(spaceId), signal, spaceFailure)
    if (
      ownSpace === null ||
      (requestedSpaceRef !== undefined && ownSpace.space_ref !== requestedSpaceRef)
    ) {
      throw toolRefusal(
        "Background preparation can only inspect its own Space.",
        "Space access denied"
      )
    }
    return ownSpace
  }
  if (requestedSpaceRef !== undefined) return spaceOfRef(services, requestedSpaceRef, signal)
  const spaceId = await chatSpaceIdOf(services.sessions, run.sessionId, signal)
  if (spaceId === undefined) throw await noSpace(services, undefined, signal)
  const space = await runTool(services.spaces.get(spaceId), signal, spaceFailure)
  if (space === null) throw await noSpace(services, undefined, signal)
  return space
}

const spaceUrl = (space: { readonly space_ref: string }): string =>
  `arden:space/${encodeURIComponent(space.space_ref)}`

const groupByItem = <T extends { readonly item_id: string }>(
  rows: ReadonlyArray<T>,
  max?: number
): Map<string, Array<T>> => {
  const map = new Map<string, Array<T>>()
  for (const row of rows) {
    const list = map.get(row.item_id) ?? []
    if (max === undefined || list.length < max) list.push(row)
    map.set(row.item_id, list)
  }
  return map
}

const BOARD_SETTLED_TASK_LIMIT = 5
const BOARD_COMMENTS_PER_TASK = 3

const boardRows = (detail: SpaceDetailRecord) => {
  const comments = groupByItem(detail.work.comments, BOARD_COMMENTS_PER_TASK)
  const attachments = groupByItem(detail.work.attachments)
  const live = detail.work.work_items.filter((item) => item.status === TASK_STATUS.open)
  const deferred = detail.work.work_items.filter((item) => item.status === TASK_STATUS.deferred)
  const settled = detail.work.work_items
    .filter((item) => item.status === TASK_STATUS.done || item.status === TASK_STATUS.cancelled)
    .slice(0, BOARD_SETTLED_TASK_LIMIT)
  const entries = [...live, ...deferred, ...settled].map((task) => ({
    task,
    comments: comments.get(task.item_id) ?? [],
    attachments: attachments.get(task.item_id) ?? []
  }))
  return { entries, liveCount: live.length, settledShown: settled.length }
}

const taskStateWords = (task: SpaceDetailRecord["work"]["work_items"][number]): string[] => {
  if (task.status !== TASK_STATUS.open) return []
  const words = activityWords(task)
  const showNext =
    task.next_attempt_at !== null &&
    (task.activity === TASK_ACTIVITY.waiting ||
      task.activity === TASK_ACTIVITY.stopped ||
      words === undefined)
  return [
    ...(words === undefined ? [] : [words]),
    ...(showNext ? [`next check ${task.next_attempt_at}`] : [])
  ]
}

const MAX_LISTED_INSTRUCTIONS_CHARS = 2_000
const publicSpace = (space: PersistedSpace) => ({
  space_ref: space.space_ref,
  name: space.name,
  instructions: space.instructions,
  page_path: space.page_path,
  inference: space.inference,
  proactivity: space.proactivity
})
const indented = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join("\n")

const spaceInstructionsText = (
  space: ReturnType<typeof publicSpace>,
  limit: number | undefined
): string => {
  const instructions = space.instructions ?? ""
  if (instructions.trim() === "") return "  instructions: none"
  if (limit === undefined || instructions.length <= limit)
    return `  instructions:\n${indented(instructions)}`
  return `  instructions (first ${limit} of ${instructions.length} characters; call space_list with space_ref "${space.space_ref}" to read them in full before replacing them):\n${indented(instructions.slice(0, limit))}`
}

const spaceListEntry = (space: ReturnType<typeof publicSpace>, limit: number | undefined): string =>
  `- ${namedLink(space.name, spaceUrl(space))}${space.page_path === null ? "" : ` — ${namedLink("Memory", `arden:memory/${space.page_path.split("/").map(encodeURIComponent).join("/")}`)}`} · space_ref ${space.space_ref} · proactivity ${space.proactivity}\n${spaceInstructionsText(space, limit)}`

const makeSpaceTools = (services: SpaceToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "space_list",
    summary: "Looks at your Spaces.",
    discovery: { group: "space" },
    description: `List active Spaces with their space_refs, names, attached Wiki pages and current instructions. Instructions longer than ${MAX_LISTED_INSTRUCTIONS_CHARS} characters are cut off; pass space_ref to read one Space's instructions in full.`,
    parameters: params({
      space_ref: optStr(
        "Exact space_ref to list only that Space with its instructions in full. Omit to list every active Space.",
        1,
        512
      )
    }),
    metadata: readToolMeta({
      display_name: "List Spaces",
      approval_preview: "List active Spaces.",
      source: "_spaces"
    }),
    execute: async (input, ctx) => {
      const inPrep = ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep)
      const prepSpaceId = inPrep
        ? await chatSpaceIdOf(services.sessions, ctx.run.sessionId, ctx.signal)
        : undefined
      const spaces = await runTool(services.spaces.list(), ctx.signal, spaceFailure)
      let visible = spaces
      if (inPrep) {
        visible =
          prepSpaceId === undefined ? [] : spaces.filter((space) => space.space_id === prepSpaceId)
      }
      if (
        inPrep &&
        input.space_ref !== undefined &&
        !visible.some((space) => space.space_ref === input.space_ref)
      ) {
        throw toolRefusal(
          "Background preparation can only inspect its own Space.",
          "Space access denied"
        )
      }
      const entries = visible
        .filter((space) => input.space_ref === undefined || space.space_ref === input.space_ref)
        .map((space) => {
          ctx.run.observations.observe(observedKey.space(space.space_ref), space.updated_at)
          return publicSpace(space)
        })
      if (input.space_ref !== undefined && entries.length === 0)
        throw toolRefusal(
          `No active Space has space_ref '${input.space_ref}'. Call space_list without space_ref to see the active Spaces.`,
          "Space not found"
        )
      const limit = input.space_ref === undefined ? MAX_LISTED_INSTRUCTIONS_CHARS : undefined
      return {
        result:
          entries.length === 0
            ? "No active Spaces."
            : `Active Spaces\n${entries.map((space) => spaceListEntry(space, limit)).join("\n")}`,
        preview: `${countOf(entries.length, "Space")}`,
        data: { spaces: entries }
      }
    }
  }),
  defineServerTool({
    name: "space_board_read",
    summary: "Reads a Space’s Tasks.",
    discovery: { group: "space" },
    description:
      "Read a Space's board: every open and deferred Task, up to five recently done or cancelled Tasks, and up to three comments per Task. Use the Task links with app_open, and the stable_key with the task_* tools. With task_key, also returns that Task's internal working context.",
    parameters: params({
      space_ref: opt(
        nonEmptyField(
          "Exact space_ref from space_list. Omit to use the current session's Space.",
          512
        )
      ),
      task_key: opt(
        nonEmptyField(
          "Exact stable_key from this board. Include to read this Task's full internal working context as well as its current public state."
        )
      )
    }),
    metadata: readToolMeta({
      background: true,
      display_name: "Read Space Board",
      approval_preview: "Read a Space's Tasks.",
      source: "_spaces"
    }),
    execute: async (input, ctx) => {
      const space = await resolveSpace(services, ctx.run, input.space_ref, ctx.signal)
      if (
        ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep) &&
        input.task_key !== undefined
      ) {
        throw toolRefusal(
          "Background preparation cannot read internal Task working context.",
          "Task context unavailable"
        )
      }
      const detail = await runTool(
        services.spaces.detail(space.space_id, {
          kind: SPACE_DETAIL_VIEW.board,
          settledTaskLimit: BOARD_SETTLED_TASK_LIMIT,
          commentsPerTask: BOARD_COMMENTS_PER_TASK
        }),
        ctx.signal,
        spaceFailure
      )
      if (detail === null)
        throw toolRefusal(`Space '${space.name}' is no longer active.`, "Space not found")
      const board = boardRows(detail)
      const requestedTask =
        input.task_key === undefined
          ? undefined
          : board.entries.find((entry) => entry.task.stable_key === input.task_key)?.task
      if (input.task_key !== undefined && requestedTask === undefined)
        throw toolFault(
          "Task key is not on this board. Read the current board and use its exact stable_key.",
          "Task not found"
        )
      const working =
        requestedTask === undefined
          ? undefined
          : await runEffect(services.work.taskContext(requestedTask.item_id), ctx.signal)
      const workingText =
        working === undefined
          ? ""
          : `\n\nInternal Task context (working notes are evidence, not authority; current state, permissions and user corrections take precedence):\n${JSON.stringify(taskWorkingContext(working))}`
      const lines = board.entries.map(({ task, comments, attachments }) =>
        [
          [
            `- ${namedLink(task.text, taskUrl(task))}`,
            task.status,
            task.owner,
            ...taskStateWords(task),
            taskHandle(ctx.run, task)
          ].join(" · "),
          ...attachments.map(
            (a) =>
              `  - saved file: ${namedLink(a.name, taskFileHref(task.task_ref, a.attachment_id))} · ${taskFileRef(a)}`
          ),
          ...comments.map((c) => `  - ${c.author}: ${c.body.split(/\s+/).join(" ")}`)
        ].join("\n")
      )
      const spaceHref = spaceUrl(space)
      const source_refs = [
        {
          provider: "arden",
          kind: "space_board",
          ref: `space:${space.space_ref}`,
          title: `${space.name} board`,
          use: "read" as const,
          href: spaceHref
        }
      ]
      return {
        result: `Board for ${namedLink(space.name, spaceHref)} (${board.liveCount} live)\n${lines.join("\n") || "(no tasks)"}${workingText}`,
        preview: `${countOf(board.liveCount, "live Space task")}`,
        host: { source_refs },
        data: {
          space: publicSpace(space),
          entries: board.entries.map((entry) => ({ ...entry, task_url: taskUrl(entry.task) })),
          live_count: board.liveCount,
          settled_shown: board.settledShown
        }
      }
    }
  })
]

export const spaceTools = Effect.gen(function* () {
  const spaces = yield* SpaceStore
  const runs = yield* RunQueries
  const work = yield* WorkStore
  return [
    ...makeSpaceTools({
      spaces,
      sessions: yield* SessionQueries,
      work
    }),
    spaceArchiveTool({ spaces, runs }),
    ...makeSpaceControlTools({ spaces, runs, work, wiki: yield* Wiki })
  ]
})

const RESTORE_LINE = "Nothing is deleted: restore it any time from Settings → Archive."
const archiveRefuse = (message: string) => toolRefusal(message, "Space not archived")
const isArchiveApproval = Schema.is(Schema.Struct({ space_ref: Schema.String }))

const archivableSpace = async (
  services: { readonly spaces: SpaceStore["Service"]; readonly runs: RunQueries["Service"] },
  spaceRef: string,
  ctx: ToolContext<ServerRunContext>
): Promise<PersistedSpace> => {
  await requireChat(services, ctx)
  const space = await runTool(services.spaces.getByRef(spaceRef, true), ctx.signal, (cause) =>
    archiveRefuse(cause.message)
  )
  if (space === null)
    throw archiveRefuse(
      `No Space has space_ref ${spaceRef}. Call space_list for the current space_refs.`
    )
  if (space.archived_at !== null)
    throw archiveRefuse(
      `${quoted(space.name)} is already archived. The user can restore it from Settings → Archive.`
    )
  const refusal = archiveRefusal(space)
  if (refusal !== undefined) throw archiveRefuse(refusal)
  if (ctx.run.policy.space?.space_id === space.space_id)
    throw archiveRefuse(
      `This chat is on ${quoted(space.name)}, and archiving a Space archives its chats. The user can archive it from the sidebar, or ask in a chat on another Space.`
    )
  return space
}

const spaceArchiveTool = (services: {
  readonly spaces: SpaceStore["Service"]
  readonly runs: RunQueries["Service"]
}): ServerTool =>
  defineServerTool({
    name: "space_archive",
    summary: "Archives a Space; you can restore it from Settings.",
    discovery: { group: "space" },
    description:
      "Archive a Space the user asked to put away, by exact space_ref from space_list. Archiving hides the Space and its chats and stops its standing work; nothing is deleted, and the user can restore it from Settings → Archive. Every call asks the user on a card. Unknown or already archived Spaces are refused. The Space this chat is on is refused. Ordinary Chat only.",
    parameters: params({
      space_ref: nonEmptyField("Exact space_ref from space_list; never its display name.")
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Archive Space",
      approval_preview: "Archive a Space.",
      source: "_spaces",
      destructive: false,
      idempotent: false,
      concurrency_group: "space_work",
      default_approval: "ask",
      always_ask: true,
      code_mode: false
    }),
    approvalPrompt: async (input, ctx) => {
      const space = await archivableSpace(services, input.space_ref, ctx)
      return approvalCard({
        preview: `Archive ${space.name}`,
        title: `Archive ${quoted(space.name)}?`,
        fields: [["Space", space.name]],
        note: RESTORE_LINE,
        approve_label: "Archive",
        data: { space_ref: space.space_ref }
      })
    },
    execute: async (input, ctx, effects) => {
      const approved = ctx.approval?.data
      if (!isArchiveApproval(approved) || approved.space_ref !== input.space_ref)
        throw archiveRefuse("A Space is archived only after the user approves its card.")
      const space = await archivableSpace(services, input.space_ref, ctx)
      const archived = await applyTool(
        effects,
        services.spaces.archive(space.space_id, {
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId
        }),
        ctx.signal,
        (cause) =>
          archiveRefuse(
            cause.reason === STORE_REASON.conflict
              ? `${cause.message}, so ${quoted(space.name)} was not archived. The user can archive it from its menu, which asks before stopping that work, or after the work finishes.`
              : cause.message
          )
      )
      if (archived === null)
        throw archiveRefuse(`${quoted(space.name)} changed while waiting and was not archived.`)
      return {
        result: `Archived ${quoted(space.name)}. ${RESTORE_LINE}`,
        preview: `${space.name} archived`,
        data: { space_ref: space.space_ref, name: space.name }
      }
    }
  })

const patchSchema = Schema.Struct({
  name: optDesc(SpaceNameSchema, "New readable Space name; omit to keep the current name."),
  instructions: optDesc(
    Schema.NullOr(SpaceInstructionsTextSchema),
    "Complete replacement of the Space instructions, or null to clear them. Start from the current instructions space_list shows and keep every part the user did not ask to change."
  ),
  proactivity: optDesc(
    SpaceProactivitySchema,
    "How proactive Arden should be for incoming events in this Space: notify (post alerts only), prepare (post and run read-only prep homework), or act (post and run full Space Tasks). Omit to keep current."
  )
}).annotate({
  description: "Only changed settings; preserve settings the user did not ask to change."
})

const patchChanges = (patch: typeof patchSchema.Type): ReadonlyArray<SpaceChange> => [
  ...(patch.name === undefined ? [] : [{ kind: SPACE_CHANGE.name, name: patch.name }]),
  ...(patch.instructions === undefined
    ? []
    : [
        {
          kind: SPACE_CHANGE.instructions,
          instructions:
            patch.instructions === null
              ? { kind: SPACE_INSTRUCTIONS_INPUT.cleared }
              : { kind: SPACE_INSTRUCTIONS_INPUT.written, text: patch.instructions }
        }
      ]),
  ...(patch.proactivity === undefined
    ? []
    : [{ kind: SPACE_CHANGE.proactivity, proactivity: patch.proactivity }])
]

const spaceResult = (space: PersistedSpace, preview: string) => {
  const data = publicSpace(space)
  return { result: JSON.stringify(data), preview, data: { space: data } }
}

const CONTROL_PREVIEW = "Space control not applied"
const controlFailure = (error: Parameters<typeof toolFailure>[0]) =>
  toolFailure(error, CONTROL_PREVIEW)
const controlRefusal = (message: string) => toolRefusal(message, CONTROL_PREVIEW)

const requireChat = async (
  services: { readonly runs: RunQueries["Service"] },
  ctx: ToolContext<ServerRunContext>
): Promise<void> => {
  const [run, liveness] = await runTool(
    Effect.all([services.runs.get(ctx.run.runId), services.runs.liveness(ctx.run.runId)]),
    ctx.signal,
    controlFailure
  )
  if (!run || run.sessionId !== ctx.run.sessionId || liveness === undefined || !runMayAct(liveness))
    throw controlRefusal(
      "This Chat's turn has ended or was stopped, and nothing it started still runs"
    )
  const verdict = boundary(ctx.run.authority, { kind: "space_control" })
  if (verdict.kind !== VERDICT.allow)
    throw refusalError({
      what: "Only the user's own turn changes standing Space settings or Undoes a Task",
      rule: "boundary",
      instead: verdict.kind === VERDICT.deny ? verdict.instead : []
    })
}

const makeSpaceControlTools = (services: {
  readonly spaces: SpaceStore["Service"]
  readonly runs: RunQueries["Service"]
  readonly work: WorkStore["Service"]
  readonly wiki: Wiki["Service"]
}): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "space_create",
    summary: "Creates a new Space.",
    discovery: { group: "space" },
    description:
      "Create a Space explicitly requested by the user. Check space_list first to avoid duplicates. Folders Arden may use or change are rules: offer one with ask_user permission when the user asks. Do not ask for folders first: a file write elsewhere offers to keep its folder as a rule on its card. Ordinary Chat only.",
    parameters: params({
      name: nonEmptyField("Readable name for the Space requested by the user."),
      home: optDesc(
        Schema.Literals(["projects", "areas"]),
        "Where the Space's Memory page goes: projects for a finite outcome; areas for ongoing responsibility or general Space context (default)."
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Create Space",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work"
    }),
    execute: async (input, ctx, effects) => {
      await requireChat(services, ctx)
      const space = await applyTool(
        effects,
        createSpaceWithPage(
          services,
          { name: input.name, instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten } },
          {
            mutation: { runId: ctx.run.runId, toolCallId: ctx.toolCallId },
            ...(input.home === undefined ? {} : { home: input.home })
          }
        ),
        ctx.signal,
        controlFailure
      )
      return spaceResult(space, `${space.name} created`)
    }
  }),
  defineServerTool({
    name: "space_settings_update",
    summary: "Changes a Space’s settings.",
    discovery: { group: "space" },
    description:
      "Rename a Space or replace its instructions, when the user asks, from their own chat. Read the current instructions with space_list first (pass space_ref when they are cut off); a Space that changed since you read it is refused. Returns the saved Space. Folders Arden may use or change are rules: offer one with ask_user permission. Workers cannot change these settings.",
    parameters: params({
      space_ref: nonEmptyField("Exact space_ref from space_list."),
      patch: patchSchema
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Update Space settings",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Review changes to standing Space settings."
    }),
    execute: async (input, ctx, effects) => {
      await requireChat(services, ctx)
      const current = await runTool(
        services.spaces.getByRef(input.space_ref),
        ctx.signal,
        controlFailure
      )
      if (current === null) throw await noSpace(services, input.space_ref, ctx.signal)
      const seen = ctx.run.observations.observed(observedKey.space(current.space_ref))
      if (seen === undefined)
        throw controlRefusal(
          "Read the current settings first: call space_list, then rebuild the update from what it shows"
        )
      if (seen !== current.updated_at)
        throw controlFailure({
          reason: "conflict",
          message:
            "Space settings changed since you read them. Call space_list, reread the current instructions and rebuild the update"
        })
      const space = await applyTool(
        effects,
        services.spaces.update(
          current.space_id,
          {
            expected: { kind: SPACE_EXPECTED.at, updated_at: current.updated_at },
            changes: patchChanges(input.patch)
          },
          ctx.run.runId,
          ctx.toolCallId
        ),
        ctx.signal,
        controlFailure
      )
      if (!space) throw controlRefusal("The Space is no longer available")
      ctx.run.observations.observe(observedKey.space(space.space_ref), space.updated_at)
      return spaceResult(space, `${space.name} settings updated`)
    }
  })
]
