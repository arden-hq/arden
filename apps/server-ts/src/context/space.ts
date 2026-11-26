import { RUN_PAGE, RUN_QUESTION_FILTER, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs"
import { Effect } from "effect"
import { ACTOR, isUserAutomation, type Actor } from "../execution/authority.js"
import { isSpaceWorkJob } from "../persistence/job-classification.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import type { WorkStore } from "../persistence/work/store.js"
import type { MemoryTurn } from "../memory/service.js"
import { PROMPTS } from "../prompts/catalog.js"
import type { SpacePageInput } from "./memory-context.js"
import { renderSpaceInstructionsSection, type SpaceView } from "./space-render.js"
import { cutText } from "@arden-hq/std/text"
import { renderPromptSection } from "../prompts/format.js"

const SPACE_CONTEXT_AUTHORITY = renderPromptSection(
  "Space context authority",
  PROMPTS.spaceAuthority
)

const SPACE_THREADS = renderPromptSection(
  "Before you answer: is this a new thread?",
  PROMPTS.spaceThreads
)

const SPACE_CONTEXT_CHATS = 50

interface SpaceConversationContextSnapshot {
  readonly authority: string
  readonly view: SpaceView
  readonly threads: string
  readonly page?: SpacePageInput
}

interface SpaceConversationContextInput {
  readonly spaceId: string | undefined
  readonly sessionId: string
  readonly spaces: SpaceStore["Service"]
  readonly memory: MemoryTurn | undefined
  readonly work: Pick<WorkStore["Service"], "questions">
}

export const spaceConversationContextSnapshot = Effect.fn("Context.spaceConversationSnapshot")(
  function* ({ spaceId, sessionId, spaces, memory, work }: SpaceConversationContextInput) {
    if (spaceId === undefined) return undefined
    const space = yield* spaces.get(spaceId)
    if (space === null) return undefined
    const detail = yield* spaces.detail(spaceId, { recentChats: SPACE_CONTEXT_CHATS })
    const conversation = detail?.sessions.find(
      (session) => session.session_id === detail.conversation_session_id
    )
    const chats = (detail?.sessions ?? []).filter(
      (session) => session.session_id !== detail?.conversation_session_id
    )
    const questions = yield* work.questions({
      filter: { kind: RUN_QUESTION_FILTER.space, space_id: spaceId },
      state: RUN_QUESTION_STATE.actionable,
      page: { kind: RUN_PAGE.first }
    })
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
        conversation:
          conversation === undefined
            ? undefined
            : {
                session_id: conversation.session_id,
                session_ref: conversation.session_ref,
                name: conversation.name ?? "Untitled",
                summary: conversation.summary ?? undefined
              },
        chats: chats.map((session) => ({
          session_id: session.session_id,
          session_ref: session.session_ref,
          name: session.name ?? "Untitled",
          summary: session.summary ?? undefined
        })),
        page: page === undefined ? undefined : { path: page.path, content: page.content },
        questions: questions.questions.map((question) => ({
          question_id: question.question_id,
          prompt: question.content.prompt,
          detail: question.content.detail ?? undefined,
          choices: question.content.choices.map((choice) => choice.label),
          task:
            question.context.task === null
              ? undefined
              : cutText(
                  items.get(question.context.task.item_id)?.text ?? question.context.task.item_id,
                  160
                )
        })),
        tasks: detail?.work.work_items ?? []
      },
      authority: SPACE_CONTEXT_AUTHORITY,
      threads: SPACE_THREADS,
      ...(page === undefined || memory === undefined
        ? {}
        : {
            page: {
              pageId: page.pageId,
              version: page.version,
              list: memory.spaceList({ pageId: page.pageId, pagePath: page.path })
            }
          })
    } satisfies SpaceConversationContextSnapshot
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
    case ACTOR.spaceReview:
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
