import type { ChatMessage } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Option, Schema } from "effect"
import {
  TaskDirectionReceiptSchema,
  type TaskDirectionReceipt
} from "../persistence/work/task-direction.js"
import {
  SpaceFactsSchema,
  spaceFacts,
  digest,
  renderSpaceChanges,
  type SpaceView
} from "./space-render.js"

export const RUNTIME_SECTION = { text: "text", space: "space", direction: "direction" } as const

export const SECTION_LIFETIME = { state: "state", epoch: "epoch", turn: "turn" } as const

export const isRuntimeContextSource = (source: unknown): source is "runtime" => source === "runtime"

export type RuntimeSection =
  | {
      readonly kind: typeof RUNTIME_SECTION.text
      readonly key: string
      readonly text: string
      readonly lifetime: (typeof SECTION_LIFETIME)[keyof typeof SECTION_LIFETIME]
    }
  | {
      readonly kind: typeof RUNTIME_SECTION.space
      readonly key: string
      readonly text: string
      readonly space: SpaceView
    }
  | {
      readonly kind: typeof RUNTIME_SECTION.direction
      readonly key: string
      readonly text: string
      readonly receipt: TaskDirectionReceipt
    }

export const textSection = (
  name: string,
  value: string | undefined,
  lifetime: (typeof SECTION_LIFETIME)[keyof typeof SECTION_LIFETIME] = SECTION_LIFETIME.state
): ReadonlyArray<RuntimeSection> => {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed === "") return []
  const heading = /^## (.+)/.exec(trimmed)?.[1]?.trim()
  return [{ kind: "text", key: heading ?? name, text: trimmed, lifetime }]
}

export interface RuntimeContext {
  readonly shared: ReadonlyArray<RuntimeSection>
  readonly sections: ReadonlyArray<RuntimeSection>
  readonly endNote: string | undefined
}

export const RUNTIME_TIER = { shared: "shared", session: "session" } as const
export type RuntimeTier = (typeof RUNTIME_TIER)[keyof typeof RUNTIME_TIER]

const RuntimeStateSchema = Schema.Struct({
  sections: Schema.Record(Schema.String, Schema.String),
  turn: Schema.Record(Schema.String, Schema.String),
  epoch: Schema.optionalKey(Schema.Array(Schema.String)),
  space: Schema.optionalKey(Schema.Struct({ key: Schema.String, facts: SpaceFactsSchema })),
  direction: Schema.optionalKey(TaskDirectionReceiptSchema),
  endNote: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export type RuntimeState = typeof RuntimeStateSchema.Type

export interface RuntimeUpdatePart {
  readonly tier: RuntimeTier
  readonly text: string
}

export type RuntimeUpdate =
  | {
      readonly kind: "full"
      readonly parts: ReadonlyArray<RuntimeUpdatePart>
      readonly state: RuntimeState
    }
  | { readonly kind: "delta"; readonly text: string; readonly state: RuntimeState }

const FULL_HEADER =
  "Current Arden runtime context. It replaces any earlier Arden runtime context; later updates name only what changed."
const DELTA_HEADER =
  "Arden runtime context update: only what changed since the last one. A section here replaces the earlier section of the same name; everything else stands."

export const runtimeUpdate = ({
  presented,
  current,
  endNoteDue
}: {
  readonly presented: RuntimeState | undefined
  readonly current: RuntimeContext
  readonly endNoteDue: boolean
}): RuntimeUpdate | undefined => {
  const sections = [...current.shared, ...current.sections]
  const state = runtimeState(sections, current.endNote, presented)
  if (presented === undefined) {
    if (sections.length === 0 && current.endNote === undefined) return undefined
    const shared = joinParts(current.shared.map((section) => section.text))
    const session = joinParts([...current.sections.map((section) => section.text), current.endNote])
    const parts = [
      ...(shared === "" ? [] : [{ tier: RUNTIME_TIER.shared, text: shared }]),
      ...(session === "" ? [] : [{ tier: RUNTIME_TIER.session, text: session }])
    ].map((part, index) =>
      index === 0 ? { ...part, text: joinParts([FULL_HEADER, part.text]) } : part
    )
    return { kind: "full", parts, state }
  }
  const changes = sectionChanges(presented, sections)
  if (changes.length === 0 && !(endNoteDue && current.endNote !== undefined)) return undefined
  return {
    kind: "delta",
    text: joinParts([
      ...(changes.length === 0 ? [] : [DELTA_HEADER, ...changes]),
      endNoteDue ? current.endNote : undefined
    ]),
    state
  }
}

export const presentedRuntimeState = (
  records: ReadonlyArray<{ readonly update: unknown; readonly state: unknown }>
): RuntimeState | undefined => {
  const latest = records.at(-1)
  const lastFullIndex = records.findLastIndex((record) => record.update === "full")
  if (latest === undefined || lastFullIndex < 0) return undefined
  const decoded = Option.getOrUndefined(decodeState(latest.state))
  if (decoded === undefined) return undefined
  if (
    decoded.endNote === undefined &&
    records.slice(lastFullIndex).some((record) => {
      const state = Option.getOrUndefined(decodeState(record.state))
      return state?.space !== undefined
    })
  )
    return undefined
  return decoded
}

const decodeState = Schema.decodeUnknownOption(RuntimeStateSchema)

export const producingTaskDirection = (
  messages: ReadonlyArray<ChatMessage>,
  toolCallId: string
): TaskDirectionReceipt | undefined => {
  const asked = messages.findIndex(
    (message) =>
      message.role === ROLE.assistant &&
      (message.tool_calls ?? []).some((call) => call.id === toolCallId)
  )
  const record = messages
    .slice(0, Math.max(asked, 0))
    .findLast(
      (message) =>
        message.role === ROLE.developer && isRuntimeContextSource(message.arden_context_source)
    )
  if (asked < 0 || record === undefined || record.role !== ROLE.developer) return undefined
  return Option.getOrUndefined(decodeState(record.arden_context_state))?.direction
}

const sectionChanges = (
  presented: RuntimeState,
  sections: ReadonlyArray<RuntimeSection>
): ReadonlyArray<string> => {
  const frozenKeys = new Set(presented.epoch ?? [])
  const present = new Set(sections.map((section) => section.key))
  const changed = sections.flatMap((section) => {
    if (section.kind === RUNTIME_SECTION.direction)
      return presented.sections[section.key] === digest(section.text) ? [] : [section.text]
    if (section.kind === RUNTIME_SECTION.space) {
      if (presented.space === undefined || presented.space.key !== section.key)
        return [section.text]
      return [renderSpaceChanges(presented.space.facts, section.space)].filter(
        (text) => text !== undefined
      )
    }
    if (section.lifetime === SECTION_LIFETIME.epoch) {
      if (frozenKeys.has(section.key) || presented.sections[section.key] !== undefined) return []
      return [section.text]
    }
    if (frozenKeys.has(section.key)) return []
    const before =
      section.lifetime === SECTION_LIFETIME.state
        ? presented.sections[section.key]
        : presented.turn[section.key]
    return before === digest(section.text) ? [] : [section.text]
  })
  const removed = [
    ...Object.keys(presented.sections),
    ...(presented.space === undefined ? [] : [presented.space.key])
  ]
    .filter((key) => !present.has(key) && !frozenKeys.has(key))
    .map((key) => `## ${key}\n\nNo longer applies.`)
  return [...changed, ...removed]
}

const runtimeState = (
  sections: ReadonlyArray<RuntimeSection>,
  endNote: string | undefined,
  presented: RuntimeState | undefined
): RuntimeState => {
  const space = sections.find((section) => section.kind === RUNTIME_SECTION.space)
  const direction = sections.find((section) => section.kind === RUNTIME_SECTION.direction)
  const epochSet = new Set<string>(presented?.epoch ?? [])
  for (const section of sections) {
    if (section.kind === RUNTIME_SECTION.text && section.lifetime === SECTION_LIFETIME.epoch)
      epochSet.add(section.key)
  }
  const epochKeys = [...epochSet]
  const sectionEntries = new Map<string, string>()
  if (presented !== undefined) {
    for (const key of epochKeys) {
      const prior = presented.sections[key]
      if (prior !== undefined) sectionEntries.set(key, prior)
    }
  }
  for (const section of sections) {
    if (section.kind === RUNTIME_SECTION.direction) {
      sectionEntries.set(section.key, digest(section.text))
    } else if (section.kind === RUNTIME_SECTION.text) {
      if (section.lifetime === SECTION_LIFETIME.state && !epochSet.has(section.key))
        sectionEntries.set(section.key, digest(section.text))
      else if (section.lifetime === SECTION_LIFETIME.epoch && !sectionEntries.has(section.key))
        sectionEntries.set(section.key, digest(section.text))
    }
  }
  return {
    sections: Object.fromEntries(sectionEntries),
    turn: Object.fromEntries(
      sections.flatMap((section) =>
        section.kind === RUNTIME_SECTION.text && section.lifetime === SECTION_LIFETIME.turn
          ? [[section.key, digest(section.text)]]
          : []
      )
    ),
    ...(epochKeys.length === 0 ? {} : { epoch: epochKeys }),
    ...(space === undefined ? {} : { space: { key: space.key, facts: spaceFacts(space.space) } }),
    ...(direction === undefined ? {} : { direction: direction.receipt }),
    endNote: endNote === undefined ? null : digest(endNote)
  }
}

const joinParts = (parts: ReadonlyArray<string | undefined>): string =>
  parts
    .flatMap((part) => (part === undefined || part.trim() === "" ? [] : [part.trim()]))
    .join("\n\n")
