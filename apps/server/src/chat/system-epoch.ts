import {
  CANONICAL_HISTORY_RESULT,
  type CanonicalHistoryStep,
  type ChatMessage,
  type ModelRequestProjection
} from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { randomUUID } from "node:crypto"
import { Option, Schema } from "effect"
import { currentIso } from "../runtime/clock.js"
import type { ChatRunnerInput } from "./runner-contract.js"

const SYSTEM_EPOCH_SOURCE = "system_epoch"
const SYSTEM_UPDATE_SOURCE = "system_update"
const UPDATE_HEADER =
  "Arden's system instructions changed since this conversation started. A section here replaces the system section of the same name; everything else still applies."

const SystemInputsSchema = Schema.Struct({
  tools: Schema.Array(Schema.String),
  interactive: Schema.Boolean
})
export type SystemInputs = typeof SystemInputsSchema.Type

type SystemRenderer = (
  tools: ReadonlySet<string>,
  interactive: boolean
) => string | PromiseLike<string>

const decodeInputs = Schema.decodeUnknownOption(SystemInputsSchema)

export const isSystemEpochRecord = (message: ChatMessage): boolean =>
  message.role === ROLE.developer &&
  (message.arden_context_source === SYSTEM_EPOCH_SOURCE ||
    message.arden_context_source === SYSTEM_UPDATE_SOURCE)

export const makeSystemEpoch = ({
  render,
  current,
  input
}: {
  readonly render: SystemRenderer
  readonly current: SystemInputs
  readonly input: Pick<ChatRunnerInput, "runId" | "turnId" | "messages">
}): {
  readonly systemPrompt: () => string | PromiseLike<string>
  readonly refreshPrompt: () => Promise<string>
  readonly step: CanonicalHistoryStep
  readonly projection: ModelRequestProjection
} => {
  const initial = epochState(input.messages)
  const renderWith = (inputs: SystemInputs) => render(new Set(inputs.tools), inputs.interactive)
  let rendered: Promise<string> | undefined
  const currentPrompt = (): Promise<string> => (rendered ??= Promise.resolve(renderWith(current)))
  const snapshot = async (record: ChatMessage | undefined): Promise<string> => {
    if (typeof record?.arden_system_prompt === "string") return record.arden_system_prompt
    const inputs = Option.getOrUndefined(decodeInputs(record?.arden_system_inputs))
    return inputs === undefined ? currentPrompt() : renderWith(inputs)
  }
  const record = (
    source: typeof SYSTEM_EPOCH_SOURCE | typeof SYSTEM_UPDATE_SOURCE,
    content: string,
    prompt: string
  ): ChatMessage => ({
    role: ROLE.developer,
    message_id: `${input.runId}:context:${source}:${randomUUID()}`,
    created_at: currentIso(),
    turn_id: input.turnId,
    arden_context_source: source,
    arden_system_prompt: prompt,
    content
  })
  return {
    systemPrompt: () => snapshot(initial.pinned),
    refreshPrompt: () => (rendered = Promise.resolve(renderWith(current))),
    step: async (context) => {
      const state = epochState(context.messages)
      const currentText = await currentPrompt()
      if (state.pinned === undefined)
        return {
          kind: CANONICAL_HISTORY_RESULT.append,
          messages: [record(SYSTEM_EPOCH_SOURCE, "", currentText)]
        }
      const before = await snapshot(state.presented ?? state.pinned)
      if (before === currentText) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      const changes = sectionChanges(before, currentText)
      const content = changes.length === 0 ? currentText : changes.join("\n\n")
      return {
        kind: CANONICAL_HISTORY_RESULT.append,
        messages: [record(SYSTEM_UPDATE_SOURCE, `${UPDATE_HEADER}\n\n${content}`, currentText)]
      }
    },
    projection: (request) => ({
      ...request,
      messages: request.messages.filter(
        (message) =>
          !(message.role === ROLE.developer && message.arden_context_source === SYSTEM_EPOCH_SOURCE)
      )
    })
  }
}

const epochState = (
  messages: ReadonlyArray<ChatMessage>
): { readonly pinned: ChatMessage | undefined; readonly presented: ChatMessage | undefined } => {
  const window = messages.slice(
    messages.findLastIndex((message) => message.role === ROLE.handoff) + 1
  )
  const epoch = window.findLastIndex(
    (message) =>
      message.role === ROLE.developer && message.arden_context_source === SYSTEM_EPOCH_SOURCE
  )
  if (epoch < 0) return { pinned: undefined, presented: undefined }
  return {
    pinned: window[epoch],
    presented: window.slice(epoch + 1).findLast(isSystemEpochRecord)
  }
}

const promptSections = (text: string): ReadonlyMap<string, string> => {
  const sections = new Map<string, string>()
  let key = ""
  let lines: Array<string> = []
  const flush = () => {
    const body = lines.join("\n").trim()
    if (body.length > 0) sections.set(key, body)
  }
  for (const line of text.split("\n")) {
    const heading = /^## (.+)$/u.exec(line)?.[1]?.trim()
    if (heading !== undefined) {
      flush()
      key = heading
      lines = [line]
    } else {
      lines.push(line)
    }
  }
  flush()
  return sections
}

const sectionChanges = (before: string, after: string): ReadonlyArray<string> => {
  const prior = promptSections(before)
  const next = promptSections(after)
  return [
    ...[...next.entries()].flatMap(([key, text]) => (prior.get(key) === text ? [] : [text])),
    ...[...prior.keys()]
      .filter((key) => !next.has(key))
      .map((key) =>
        key === ""
          ? "The opening system instructions no longer apply."
          : `## ${key}\n\nNo longer applies.`
      )
  ]
}
