import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CANONICAL_HISTORY_RESULT,
  type CanonicalHistoryStepResult,
  type ChatMessage,
  type JsonObject
} from "@arden-hq/loop"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { ChatRunnerInput } from "./runner-contract.js"
import { currentIso } from "../runtime/clock.js"

export const DEVELOPER_CONTEXT_SOURCE = {
  localInstructions: "local_instructions",
  localTime: "local_time",
  stepLimit: "step_limit"
} as const
type DeveloperContextSource =
  (typeof DEVELOPER_CONTEXT_SOURCE)[keyof typeof DEVELOPER_CONTEXT_SOURCE]

const DEVELOPER_CONTEXT_LABEL: Readonly<Record<DeveloperContextSource, string>> = {
  local_instructions: "local instructions",
  local_time: "local time",
  step_limit: "step limit"
}

const renderDeveloperContext = ({
  source,
  content
}: {
  readonly source: DeveloperContextSource
  readonly content: string
}): string => {
  const label = DEVELOPER_CONTEXT_LABEL[source]
  return [
    `Current Arden ${label}; this replaces earlier Arden ${label} updates.`,
    content.trim().length === 0 ? "(none)" : content
  ].join("\n\n")
}

export const developerContextUpdate = ({
  messages,
  input,
  source,
  content,
  metadata = {}
}: {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly input: Pick<ChatRunnerInput, "runId" | "turnId">
  readonly source: DeveloperContextSource
  readonly content: string
  readonly metadata?: JsonObject
}): CanonicalHistoryStepResult => {
  const previous = messages.reduce<ChatMessage | undefined>(
    (last, message) =>
      message.role === ROLE.developer && message.arden_context_source === source ? message : last,
    undefined
  )
  if (previous === undefined && content.trim().length === 0) {
    return { kind: CANONICAL_HISTORY_RESULT.unchanged }
  }
  const rendered = renderDeveloperContext({ source, content })
  if (
    previous?.content === rendered &&
    Object.entries(metadata).every(([key, value]) => isDeepStrictEqual(previous[key], value))
  ) {
    return { kind: CANONICAL_HISTORY_RESULT.unchanged }
  }
  return {
    kind: CANONICAL_HISTORY_RESULT.append,
    messages: [
      {
        role: ROLE.developer,
        message_id: `${input.runId}:context:${source}:${randomUUID()}`,
        created_at: currentIso(),
        turn_id: input.turnId,
        ...metadata,
        arden_context_source: source,
        content: rendered
      }
    ]
  }
}
