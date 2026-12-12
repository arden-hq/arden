import { RUN_PAGE, RUN_QUESTION_FILTER, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs"
import { isTaskUnfinished } from "@arden-hq/protocol/spaces/work"
import { sha256Base64Url } from "@arden-hq/std/hash"
import { byteLength, clipLine, cutBytes, cutText } from "@arden-hq/std/text"
import { Effect, Schema } from "effect"
import { ACTOR, isUserAutomation, type Actor } from "../execution/authority.js"
import type { RenderedMemory } from "../memory/retrieval.js"
import type { MemoryTurn } from "../memory/service.js"
import { isSpaceWorkJob } from "../persistence/job-classification.js"
import { SPACE_DETAIL_VIEW, type SpaceStore } from "../persistence/spaces/store.js"
import { activityWords } from "../persistence/work/public.js"
import type { WorkStore } from "../persistence/work/store.js"
import { type TaskRecord } from "../persistence/work/task-record.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import { chatHref } from "../sessions/chat-href.js"

export interface SpaceView {
  readonly space_id: string
  readonly name: string
  readonly instructions: string | undefined
  readonly isConversation: boolean
  readonly conversation?: SpaceChatView | undefined
  readonly chats: ReadonlyArray<SpaceChatView>
  readonly page: { readonly path: string; readonly content: string } | undefined
  readonly questions: ReadonlyArray<SpaceQuestionView>
  readonly tasks: ReadonlyArray<SpaceTaskView>
  readonly settledCount?: number | undefined
}

export interface SpaceChatView {
  readonly session_id: string
  readonly session_ref: string
  readonly name: string
  readonly summary: string | undefined
}

interface SpaceQuestionView {
  readonly question_id: string
  readonly prompt: string
  readonly detail: string | undefined
  readonly choices: ReadonlyArray<string>
  readonly task: string | undefined
}

type SpaceTaskView = Pick<
  TaskRecord,
  | "item_id"
  | "task_ref"
  | "stable_key"
  | "text"
  | "status"
  | "owner"
  | "activity"
  | "waiting_on"
  | "blocked"
  | "stop_reason"
  | "stop_kind"
  | "next_attempt_at"
>

export interface SpacePageShown {
  readonly outcome: "whole" | "cut" | "dropped"
  readonly sent: number
}

export interface SpacePageInput {
  readonly pageId: string
  readonly version: string
  readonly list: (maxBytes: number) => RenderedMemory
}

export const SPACE_INSTRUCTIONS_MAX_BYTES = 4_000
const SPACE_PAGE_MAX_BYTES = 4_000
const SPACE_CHANGES_MAX_BYTES = 4_000
const SETTLED_TASKS_SHOWN = 15
const TRACKED_SETTLED_TASKS = 30
const TRACKED_CHATS = 50
const MORE_LINE_BYTES = 120
const INSTRUCTIONS_CUT = "\n[Cut to fit: the rest of the Space instructions is left out.]"
const SPACE_CONTEXT_AUTHORITY = renderPromptSection(
  "Space context authority",
  PROMPTS.spaceAuthority
)
const SPACE_THREADS = renderPromptSection(
  "Before you answer: is this a new thread?",
  PROMPTS.spaceThreads
)

export const SpaceFactsSchema = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  chats: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, summary: Schema.String })
  ),
  page: Schema.optionalKey(Schema.Struct({ path: Schema.String, content: Schema.String })),
  questions: Schema.Array(Schema.Struct({ id: Schema.String, prompt: Schema.String })),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      status: Schema.Literals(["open", "deferred", "done", "cancelled"]),
      state: Schema.String
    })
  )
})
export type SpaceFacts = typeof SpaceFactsSchema.Type

export const digest = (value: string): string => sha256Base64Url(value).slice(0, 16)

const fitInstructions = (instructions: string, room: number): string =>
  cutBytes(instructions, Math.max(0, room), { suffix: INSTRUCTIONS_CUT })

const renderSpaceInstructionsSection = (
  space: {
    readonly name: string
    readonly instructions: string | null | undefined
  },
  maxBytes: number = SPACE_INSTRUCTIONS_MAX_BYTES
): string | undefined => {
  const trimmed = space.instructions?.trim()
  if (!trimmed) return undefined
  return renderPromptSection(
    "Space instructions",
    `Operating instructions for Space "${space.name}". Follow them within higher-priority instructions.\n\n${fitInstructions(trimmed, maxBytes)}`
  )
}

export const renderSpaceContext = (
  view: SpaceView,
  {
    maxBytes,
    instructionsBytes,
    pageBytes
  }: {
    readonly maxBytes: number
    readonly instructionsBytes: number
    readonly pageBytes: number
  },
  hasTool: (name: string) => boolean = () => true
): { readonly text: string; readonly page: SpacePageShown | undefined } => {
  const intro = [
    "## Current Space",
    "",
    `Space "${view.name}". ${
      view.isConversation
        ? "This chat is the Space's own conversation."
        : "This chat is one of the Space's chats, not its own conversation."
    }`,
    ...(view.isConversation || view.conversation === undefined
      ? []
      : [`The Space's own conversation: ${chatLine(view.conversation).slice(2)}`])
  ].join("\n")
  const navigation = [
    "session_list",
    "session_search_transcripts",
    "session_read",
    "space_board_read",
    "ask_user"
  ].every(hasTool)
    ? PROMPTS.spaceNavigation
    : ""
  const board = hasTool("space_board_read") ? " — use space_board_read" : ""
  const chats = hasTool("session_list") ? " — use session_list" : ""
  const instructionsTitle = "\n\nSpace instructions:\n"
  const roomInHead =
    maxBytes - byteLength(intro) - byteLength(instructionsTitle) - byteLength(navigation) - 4
  const head =
    view.instructions === undefined
      ? intro
      : `${intro}${instructionsTitle}${fitInstructions(
          view.instructions,
          Math.min(instructionsBytes, roomInHead)
        )}`
  let remaining = maxBytes - byteLength(head) - byteLength(navigation) - 4
  const blocks: Array<string> = []
  const place = (block: string | undefined): void => {
    if (block === undefined) return
    blocks.push(block)
    remaining -= byteLength(block) + 2
  }
  const tasks = rankedTasks(view.tasks)
  const open = tasks.filter((task) => isTaskUnfinished(task.status))
  const loadedSettled = tasks.filter((task) => !isTaskUnfinished(task.status))
  const settled = loadedSettled.slice(0, SETTLED_TASKS_SHOWN)
  const totalSettled = Math.max(loadedSettled.length, view.settledCount ?? loadedSettled.length)
  const hiddenTasks = totalSettled - settled.length
  place(
    fitList({
      title: `Open questions (${view.questions.length}):`,
      lines: view.questions.map(questionLine),
      more: (count) => `+${count} more open questions${board}`,
      budget: remaining
    })
  )
  place(
    fitList({
      title: `Tasks (${open.length} open, ${totalSettled} settled):`,
      lines: [...open, ...settled].map(taskLine),
      more: (count) => `+${count + hiddenTasks} more Tasks${board}`,
      budget: remaining,
      hidden: hiddenTasks
    })
  )
  place(
    fitList({
      title: "Other recent chats in this Space:",
      lines: view.chats.map(chatLine),
      more: (count) => `+${count} more chats${chats}`,
      budget: remaining
    })
  )
  const page =
    view.page === undefined ? undefined : pageBlock(view.page, Math.min(remaining, pageBytes))
  place(page?.text)
  let shown: SpacePageShown | undefined
  if (view.page !== undefined) {
    shown =
      page === undefined
        ? { outcome: "dropped", sent: 0 }
        : { outcome: page.sent === view.page.content.length ? "whole" : "cut", sent: page.sent }
  }
  return { text: [head, ...blocks, navigation].filter(Boolean).join("\n\n"), page: shown }
}

export const spaceFacts = (view: SpaceView): SpaceFacts => ({
  name: view.name,
  instructions: digest(view.instructions ?? ""),
  chats: view.chats.slice(0, TRACKED_CHATS).map((chat) => ({
    id: chat.session_id,
    name: chat.name,
    summary: digest(chat.summary ?? "")
  })),
  ...(view.page === undefined
    ? {}
    : { page: { path: view.page.path, content: digest(view.page.content) } }),
  questions: view.questions.map((question) => ({
    id: question.question_id,
    prompt: cutText(question.prompt, 200)
  })),
  tasks: [
    ...view.tasks.filter((task) => isTaskUnfinished(task.status)),
    ...view.tasks.filter((task) => !isTaskUnfinished(task.status)).slice(0, TRACKED_SETTLED_TASKS)
  ].map((task) => ({
    id: task.item_id,
    title: taskTitle(task),
    status: task.status,
    state: stateWords(task).join(" · ")
  }))
})

export const renderSpaceChanges = (
  previous: SpaceFacts,
  view: SpaceView,
  { maxBytes = SPACE_CHANGES_MAX_BYTES }: { readonly maxBytes?: number } = {}
): string | undefined => {
  const current = spaceFacts(view)
  const lines = [
    ...(previous.name === current.name ? [] : [`- This Space is now named "${view.name}".`]),
    ...questionChanges(previous, view),
    ...taskChanges(previous, current, view),
    ...chatChanges(previous, current, view)
  ]
  const blocks = [
    ...(previous.instructions === current.instructions
      ? []
      : [
          view.instructions === undefined
            ? "The Space no longer has instructions."
            : `The Space instructions changed; they now read:\n${fitInstructions(view.instructions, SPACE_INSTRUCTIONS_MAX_BYTES)}`
        ]),
    ...pageChange(previous, current, view)
  ]
  if (lines.length === 0 && blocks.length === 0) return undefined
  const list = fitList({
    title: "## Current Space — what changed",
    lines,
    more: (count) => `+${count} more Space changes — use space_board_read`,
    budget: maxBytes
  })
  return [list ?? "## Current Space — what changed", ...blocks].join("\n\n")
}

const taskText = (task: { readonly text: string } | undefined): string | undefined =>
  task === undefined ? undefined : cutText(task.text, 160)

const chatView = (session: {
  readonly session_id: string
  readonly session_ref: string
  readonly name: string | null
  readonly summary: string | null
}): SpaceChatView => ({
  session_id: session.session_id,
  session_ref: session.session_ref,
  name: session.name ?? "Untitled",
  summary: session.summary ?? undefined
})

export const spaceConversationContextSnapshot = Effect.fn("Context.spaceConversationSnapshot")(
  function* ({
    spaceId,
    sessionId,
    spaces,
    memory,
    work
  }: {
    readonly spaceId: string | undefined
    readonly sessionId: string
    readonly spaces: SpaceStore["Service"]
    readonly memory: MemoryTurn | undefined
    readonly work: Pick<WorkStore["Service"], "questions">
  }) {
    if (spaceId === undefined) return undefined
    const space = yield* spaces.get(spaceId)
    if (space === null) return undefined
    const questions = yield* work.questions({
      filter: { kind: RUN_QUESTION_FILTER.space, space_id: spaceId },
      state: RUN_QUESTION_STATE.actionable,
      page: { kind: RUN_PAGE.first }
    })
    const questionTaskIds = [
      ...new Set(
        questions.questions
          .map((question) => question.context.task?.item_id)
          .filter((itemId): itemId is string => itemId !== undefined)
      )
    ]
    const detail = yield* spaces.detail(spaceId, {
      kind: SPACE_DETAIL_VIEW.context,
      recentChats: TRACKED_CHATS,
      settledTaskLimit: TRACKED_SETTLED_TASKS,
      ...(questionTaskIds.length === 0 ? {} : { includeTaskIds: questionTaskIds })
    })
    const conversation = detail?.sessions.find(
      (session) => session.session_id === detail.conversation_session_id
    )
    const chats = (detail?.sessions ?? []).filter(
      (session) => session.session_id !== detail?.conversation_session_id
    )
    const items = new Map((detail?.work.work_items ?? []).map((task) => [task.item_id, task]))
    const page =
      space.page_id === null || memory === undefined
        ? undefined
        : yield* memory
            .readContent(space.page_id)
            .pipe(Effect.catchTag("WikiError", () => Effect.succeed(undefined)))
    return {
      view: {
        space_id: space.space_id,
        name: space.name,
        instructions: space.instructions ?? undefined,
        isConversation: sessionId === detail?.conversation_session_id,
        conversation: conversation === undefined ? undefined : chatView(conversation),
        chats: chats.map(chatView),
        page: page === undefined ? undefined : { path: page.path, content: page.content },
        questions: questions.questions.map((question) => ({
          question_id: question.question_id,
          prompt: question.content.prompt,
          detail: question.content.detail ?? undefined,
          choices: question.content.choices.map((choice) => choice.label),
          task:
            question.context.task === null
              ? undefined
              : taskText(items.get(question.context.task.item_id))
        })),
        tasks: detail?.work.work_items ?? [],
        settledCount: detail?.settled_task_count ?? 0
      } satisfies SpaceView,
      authority: SPACE_CONTEXT_AUTHORITY,
      threads: SPACE_THREADS,
      ...(page === undefined || memory === undefined
        ? {}
        : {
            page: {
              pageId: page.pageId,
              version: page.version,
              list: memory.spaceList({ pageId: page.pageId, pagePath: page.path })
            } satisfies SpacePageInput
          })
    }
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Space conversation context unavailable", cause).pipe(Effect.as(undefined))
  )
)

const receivesSpaceInstructions = (actor: Actor): boolean => {
  switch (actor.kind) {
    case ACTOR.person:
    case ACTOR.unrecorded:
      return false
    case ACTOR.automation:
      return isUserAutomation(actor) || isSpaceWorkJob(actor)
    case ACTOR.taskWorker:
      return true
    case ACTOR.agent:
      return actor.root !== ACTOR.unrecorded
  }
}

export const spaceInstructionsContext = Effect.fn("Context.spaceInstructions")(function* ({
  spaceId,
  actor,
  spaces,
  sessionId,
  runId
}: {
  readonly spaceId: string | undefined
  readonly actor: Actor
  readonly spaces: Pick<SpaceStore["Service"], "get">
  readonly sessionId: string
  readonly runId: string
}) {
  if (spaceId === undefined || !receivesSpaceInstructions(actor)) return undefined
  return yield* spaces.get(spaceId).pipe(
    Effect.map((found) => (found === null ? undefined : renderSpaceInstructionsSection(found))),
    Effect.catchCause((cause) =>
      Effect.logWarning("Space instructions unavailable", {
        sessionId,
        runId,
        spaceId,
        cause
      }).pipe(Effect.as(undefined))
    )
  )
})

const questionChanges = (previous: SpaceFacts, view: SpaceView): ReadonlyArray<string> => {
  const before = new Set(previous.questions.map((question) => question.id))
  const now = new Set(view.questions.map((question) => question.question_id))
  return [
    ...view.questions
      .filter((question) => !before.has(question.question_id))
      .map((question) => `- New question: ${questionLine(question).slice(2)}`),
    ...previous.questions
      .filter((question) => !now.has(question.id))
      .map((question) => `- No longer open: question "${question.prompt}".`)
  ]
}

const taskChanges = (
  previous: SpaceFacts,
  current: SpaceFacts,
  view: SpaceView
): ReadonlyArray<string> => {
  const before = new Map(previous.tasks.map((task) => [task.id, task]))
  const tracked = new Set(current.tasks.map((task) => task.id))
  return [
    ...rankedTasks(view.tasks.filter((task) => tracked.has(task.item_id))).flatMap((task) => {
      const was = before.get(task.item_id)
      if (was === undefined) return [`- New Task: ${taskLine(task).slice(2)}`]
      const title = taskTitle(task)
      const state = stateWords(task).join(" · ")
      return [
        ...(was.title === title
          ? []
          : [`- Task "${was.title}" is now titled ${taskLink(task)} · key ${task.stable_key}`]),
        ...(was.state === state
          ? []
          : [`- Task ${taskLink(task)} is now ${state} (was ${was.state}).`])
      ]
    }),
    ...previous.tasks
      .filter((task) => !tracked.has(task.id) && isTaskUnfinished(task.status))
      .map((task) => `- Task "${task.title}" is no longer on this Space.`)
  ]
}

const chatChanges = (
  previous: SpaceFacts,
  current: SpaceFacts,
  view: SpaceView
): ReadonlyArray<string> => {
  const before = new Map(previous.chats.map((chat) => [chat.id, chat]))
  const now = new Set(current.chats.map((chat) => chat.id))
  return [
    ...view.chats.slice(0, TRACKED_CHATS).flatMap((chat) => {
      const was = before.get(chat.session_id)
      if (was === undefined) return [`- New chat in this Space: ${chatLine(chat).slice(2)}`]
      return was.name === chat.name && was.summary === digest(chat.summary ?? "")
        ? []
        : [`- Chat updated: ${chatLine(chat).slice(2)}`]
    }),
    ...previous.chats
      .filter((chat) => !now.has(chat.id))
      .map((chat) => `- Chat "${chat.name}" is no longer in this Space.`)
  ]
}

const pageChange = (
  previous: SpaceFacts,
  current: SpaceFacts,
  view: SpaceView
): ReadonlyArray<string> => {
  if (
    previous.page?.path === current.page?.path &&
    previous.page?.content === current.page?.content
  )
    return []
  if (view.page === undefined) return ["The Space no longer has a memory page."]
  const block = pageBlock(
    view.page,
    SPACE_PAGE_MAX_BYTES,
    "The Space memory page changed; it now reads"
  )
  return block === undefined ? [] : [block.text]
}

const ACTIVITY_RANK: Record<SpaceTaskView["activity"], number> = {
  needs_you: 0,
  working: 1,
  stopped: 2,
  waiting: 3,
  on_hold: 4,
  idle: 5
}

const STATUS_RANK: Record<SpaceTaskView["status"], number> = {
  open: 0,
  deferred: 1,
  done: 2,
  cancelled: 2
}

const rankedTasks = (tasks: ReadonlyArray<SpaceTaskView>): ReadonlyArray<SpaceTaskView> =>
  tasks
    .map((task, index) => ({ task, index }))
    .sort(
      (left, right) =>
        STATUS_RANK[left.task.status] - STATUS_RANK[right.task.status] ||
        (isTaskUnfinished(left.task.status) ? ACTIVITY_RANK[left.task.activity] : 0) -
          (isTaskUnfinished(right.task.status) ? ACTIVITY_RANK[right.task.activity] : 0) ||
        left.index - right.index
    )
    .map((entry) => entry.task)

const stateWords = (task: SpaceTaskView): ReadonlyArray<string> =>
  isTaskUnfinished(task.status)
    ? [task.status, task.owner, activityWords(task, (reason) => cutText(reason, 160)) ?? "idle"]
    : [task.status]

const taskTitle = (task: SpaceTaskView): string => clipLine(task.text, 160)
const linkLabel = (label: string): string => label.replace(/[\\[\]]/g, "\\$&")
const taskLink = (task: SpaceTaskView): string =>
  `[${linkLabel(taskTitle(task))}](arden:task/${encodeURIComponent(task.task_ref)})`

const taskLine = (task: SpaceTaskView): string =>
  [
    `- ${taskLink(task)}`,
    ...stateWords(task),
    ...(isTaskUnfinished(task.status) && task.next_attempt_at !== null
      ? [`next check ${task.next_attempt_at}`]
      : []),
    `key ${task.stable_key}`
  ].join(" · ")

const questionLine = (question: SpaceQuestionView): string =>
  [
    `- "${clipLine(question.prompt, 400)}"`,
    ...(question.task === undefined ? [] : [`Task "${question.task}"`]),
    ...(question.detail === undefined ? [] : [`detail: ${clipLine(question.detail, 300)}`]),
    ...(question.choices.length === 0 ? [] : [`choices: ${question.choices.join(" / ")}`])
  ].join(" · ")

const chatLine = (chat: SpaceChatView): string => {
  const name = linkLabel(cutText(chat.name, 120))
  const link = `[${name}](${chatHref({ publicRef: chat.session_ref })})`
  return chat.summary === undefined ? `- ${link}` : `- ${link} — ${clipLine(chat.summary, 300)}`
}

const pageBlock = (
  page: NonNullable<SpaceView["page"]>,
  budget: number,
  title = "Space memory page"
): { readonly text: string; readonly sent: number } | undefined => {
  const heading = `${title} (${page.path}):`
  const continues = `(The page continues; read ${page.path} for the rest.)`
  if (byteLength(heading) + byteLength(continues) + 2 > budget) return undefined
  if (byteLength(heading) + byteLength(page.content) + 1 <= budget)
    return { text: `${heading}\n${page.content}`, sent: page.content.length }
  const kept: Array<string> = []
  let used = byteLength(heading) + byteLength(continues) + 2
  for (const line of page.content.split("\n")) {
    const cost = byteLength(line) + 1
    if (used + cost > budget) break
    kept.push(line)
    used += cost
  }
  return {
    text: [heading, ...kept, continues].join("\n"),
    sent: kept.reduce((chars, line) => chars + line.length + 1, 0)
  }
}

const fitList = ({
  title,
  lines,
  more,
  budget,
  hidden = 0
}: {
  readonly title: string
  readonly lines: ReadonlyArray<string>
  readonly more: (count: number) => string
  readonly budget: number
  readonly hidden?: number
}): string | undefined => {
  if (lines.length === 0) return undefined
  const kept: Array<string> = []
  let used = byteLength(title)
  for (const line of lines) {
    const cost = byteLength(line) + 1
    const isLast = kept.length === lines.length - 1 && hidden === 0
    if (used + cost + (isLast ? 0 : MORE_LINE_BYTES) > budget) break
    kept.push(line)
    used += cost
  }
  if (kept.length === 0 && used + MORE_LINE_BYTES > budget) return undefined
  const left = lines.length - kept.length
  return [title, ...kept, ...(left + hidden > 0 ? [more(left)] : [])].join("\n")
}
