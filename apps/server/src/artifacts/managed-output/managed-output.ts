import {
  truncateToolResult,
  type JsonObject,
  type JsonValue,
  type ToolResult
} from "@arden-hq/loop"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect"

import { isJsonObject } from "../../persistence/json.js"
import { ManagedOutputLifecycleStore } from "../../persistence/managed-output/lifecycle-store.js"

import {
  isManagedObjectSource,
  managedObjectRefParts,
  readManagedObjectDescriptor,
  type ManagedObjectDescriptor,
  type ManagedObjectSource
} from "../../persistence/managed-output/descriptor.js"
import { managedShortRef } from "../../persistence/managed-output/ref.js"
import {
  makeManagedObjectStore,
  type ManagedObjectStore
} from "../../persistence/managed-output/object-store.js"

const INLINE_LIMIT = { maxBytes: 50 * 1024, maxLines: 2_000 } as const
const PREVIEW_LIMIT = { maxBytes: 4 * 1024, maxLines: 80 } as const
const LABEL_LIMIT = { maxBytes: 1_024, maxLines: 20 } as const
const MAX_INLINE_DATA_BYTES = 16 * 1024
const MAX_SOURCE_REFS = 64
const MAX_SOURCE_REFS_BYTES = 1024 * 1024

const SPILL_KIND = {
  content: "content",
  data: "data",
  both: "both"
} as const

const CONTENT_ENCODING = {
  raw: "raw",
  compactJson: "compact_json"
} as const

const ContentEncodingSchema = Schema.Literals([CONTENT_ENCODING.raw, CONTENT_ENCODING.compactJson])
type ContentEncoding = (typeof ContentEncodingSchema)["Type"]

const ManagedOutputSpillSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SPILL_KIND.content),
    content_encoding: Schema.optionalKey(ContentEncodingSchema)
  }),
  Schema.Struct({
    kind: Schema.Literal(SPILL_KIND.data)
  }),
  Schema.Struct({
    kind: Schema.Literal(SPILL_KIND.both),
    content_encoding: Schema.optionalKey(ContentEncodingSchema)
  })
])
type ManagedOutputSpill = (typeof ManagedOutputSpillSchema)["Type"]

const decodeManagedOutputSpill = Schema.decodeUnknownOption(ManagedOutputSpillSchema)

type ManagedOutputSource = ManagedObjectSource
export type ManagedOutputDescriptor = ManagedObjectDescriptor

export const readManagedOutputDescriptor = (value: unknown): ManagedOutputDescriptor | null =>
  readManagedObjectDescriptor(value) ?? null

type ManagedTextResult =
  | { readonly status: "inline"; readonly content: string; readonly descriptor: null }
  | {
      readonly status: "localized"
      readonly content: string
      readonly descriptor: ManagedOutputDescriptor
    }

type OutputReader = "file_read" | "exec_command" | "code_mode" | null

export interface ManagedOutputWriter {
  readonly read: ManagedObjectStore["read"]
  readonly meta: ManagedObjectStore["meta"]
  readonly countLines: ManagedObjectStore["countLines"]
  readonly readSlice: ManagedObjectStore["readSlice"]
  readonly readLines: ManagedObjectStore["readLines"]
  readonly grep: ManagedObjectStore["grep"]
  readonly grantToNewSession: ManagedObjectStore["grantToNewSession"]
  readonly ownerDigests: ManagedObjectStore["ownerDigests"]
  readonly resolve: ManagedObjectStore["resolve"]
  readonly removeOwner: ManagedObjectStore["removeOwner"]
  readonly collectDigest: ManagedObjectStore["collectDigest"]
  readonly size: ManagedObjectStore["size"]
  readonly removeFromSession: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<boolean>
  readonly localizeText: (input: {
    readonly sessionId: string
    readonly text: string
    readonly source: ManagedOutputSource
    readonly format?: "text" | "json"
    readonly reader?: OutputReader
    readonly force?: boolean
  }) => Promise<ManagedTextResult>
  readonly localizeUserMessage: (input: {
    readonly sessionId: string
    readonly messageId: string
    readonly text: string
  }) => Promise<ManagedTextResult>
  readonly localizeToolResult: (input: {
    readonly reader?: OutputReader
    readonly sessionId: string
    readonly result: ToolResult
    readonly source: ManagedOutputSource
  }) => Promise<ToolResult>
  readonly hydrateToolResult: (input: {
    readonly sessionId: string
    readonly result: ToolResult
  }) => Promise<ToolResult>
  readonly copyToSession: (input: {
    readonly descriptor: ManagedOutputDescriptor
    readonly sessionId: string
    readonly source?: ManagedOutputSource
  }) => Promise<ManagedTextResult>
}

export const managedOutputHandle = (descriptor: ManagedOutputDescriptor): string =>
  managedShortRef({ digest: descriptor.sha256, format: descriptor.format })

const descriptorText = (
  descriptor: ManagedOutputDescriptor,
  reader: OutputReader = "file_read"
): string => {
  const handle = managedOutputHandle(descriptor)
  const lines = [
    "[Full output saved as a private managed object.]",
    `Reference: ${handle}`,
    `Bytes: ${descriptor.bytes}`,
    `Format: ${descriptor.format}`
  ]
  if (reader === "code_mode") {
    lines.push(
      `Inspect inside code_mode with blob.info/read/lines/grep(${JSON.stringify(handle)}, ...) or file_read with ${JSON.stringify({ path: handle, offset: 1, limit: 400 })}.`
    )
  } else if (reader === "file_read") {
    lines.push(
      `Use file_read with ${JSON.stringify({ path: handle, offset: 1, limit: 400 })} to inspect it.`
    )
  } else if (reader === "exec_command") {
    lines.push(
      `Inspect this output without running the command again. Call exec_command with ${JSON.stringify({ read_output: { ref: handle, offset: 1, limit: 100 } })}. Change offset or use grep inside read_output. Omit cmd.`
    )
  }
  return lines.join("\n")
}

const localizedPreview = (
  text: string,
  descriptor: ManagedOutputDescriptor,
  reader?: OutputReader
): string => {
  const preview = truncateToolResult(text, PREVIEW_LIMIT)
  return `${preview.length === 0 ? "(No textual preview.)" : preview}\n\n${descriptorText(descriptor, reader)}`
}

const SOURCE_REF_FIELDS = [
  "provider",
  "kind",
  "ref",
  "path",
  "title",
  "url",
  "uri",
  "mime_type",
  "server",
  "tool",
  "published_at",
  "sha256",
  "format",
  "owner_session_hash",
  "snapshot_ref",
  "revision",
  "bytes"
] as const

const LOCATOR_FIELDS: ReadonlySet<string> = new Set(["ref", "path", "url", "uri"])
const TITLE_FIELD = "title"

const compactSourceRef = (value: unknown): JsonValue | null => {
  if (!Predicate.isObject(value)) return null
  const compact: Record<string, JsonValue> = {}
  for (const field of SOURCE_REF_FIELDS) {
    if (!(field in value)) continue
    const next = value[field]
    if (typeof next === "string") {
      const locator = LOCATOR_FIELDS.has(field)
      let limit = 256
      if (locator) limit = 8192
      else if (field === TITLE_FIELD) limit = 512
      compact[field] = next.slice(0, limit)
    } else if (typeof next === "number" && Number.isFinite(next)) compact[field] = next
    else if (typeof next === "boolean" || next === null) compact[field] = next
  }
  if ("source" in value && isManagedObjectSource(value.source)) {
    compact["source"] = value.source
  }
  return Object.keys(compact).length === 0 ? null : compact
}

const compactSourceRefs = (value: unknown): ReadonlyArray<JsonValue> | undefined => {
  if (!Array.isArray(value)) return undefined
  const refs: JsonValue[] = []
  let bytes = 0
  for (const candidate of value) {
    const compact = compactSourceRef(candidate)
    if (compact === null) continue
    const next = Buffer.byteLength(JSON.stringify(compact), "utf8")
    if (refs.length >= MAX_SOURCE_REFS || bytes + next > MAX_SOURCE_REFS_BYTES) break
    refs.push(compact)
    bytes += next
  }
  return refs.length === 0 ? undefined : refs
}

const jsonBytes = (value: JsonValue): number => Buffer.byteLength(JSON.stringify(value), "utf8")

const spilledData = (data: JsonObject, pinned: JsonObject): JsonObject => {
  const sized = Object.entries(data)
    .filter(([key]) => !(key in pinned))
    .map(([key, value]) => ({ key, value, bytes: jsonBytes(value) }))
    .toSorted((a, b) => a.bytes - b.bytes)
  let room = MAX_INLINE_DATA_BYTES - jsonBytes(pinned) - jsonBytes(sized.map((field) => field.key))
  const kept: Record<string, JsonValue> = {}
  const omitted: Array<string> = []
  for (const field of sized) {
    if (field.bytes > room) {
      omitted.push(field.key)
      continue
    }
    kept[field.key] = field.value
    room -= field.bytes
  }
  return { ...kept, ...pinned, ...(omitted.length === 0 ? {} : { omitted_keys: omitted }) }
}

type OutputLifecycle = Pick<
  ManagedOutputLifecycleStore["Service"],
  "withLiveSession" | "forgetOutput" | "completeGc"
>

const unfenced: OutputLifecycle = {
  withLiveSession: (_sessionId, action) => action(),
  forgetOutput: (input) => input.remove(),
  completeGc: async (_sessionId, _digest, action) => {
    await action()
    return true
  }
}

export const makeManagedOutputWriter = (
  root: string,
  lifecycle: OutputLifecycle = unfenced
): ManagedOutputWriter => {
  const objects = makeManagedObjectStore(root)
  const fence = lifecycle.withLiveSession

  const removeFromSession: ManagedOutputWriter["removeFromSession"] = async (input) => {
    const { ref } = input
    const parsed = managedObjectRefParts(ref)
    if (parsed === undefined) throw new Error("Managed-output ref is invalid")
    const removed = await lifecycle.forgetOutput({
      sessionId: input.sessionId,
      digest: parsed.digest,
      remove: () => objects.removeRef({ sessionId: input.sessionId, ref })
    })
    await lifecycle.completeGc(input.sessionId, parsed.digest, async () => {
      await objects.collectDigest(parsed.digest)
    })
    return removed
  }

  const localizeText: ManagedOutputWriter["localizeText"] = async (input) => {
    if (input.force !== true && truncateToolResult(input.text, INLINE_LIMIT) === input.text) {
      return { status: "inline", content: input.text, descriptor: null }
    }
    const descriptor = await fence(input.sessionId, () =>
      objects.publish({
        sessionId: input.sessionId,
        text: input.text,
        format: input.format ?? "text",
        source: input.source
      })
    )
    return {
      status: "localized",
      content: localizedPreview(input.text, descriptor, input.reader),
      descriptor
    }
  }

  const localizeUserMessage: ManagedOutputWriter["localizeUserMessage"] = async (input) => {
    if (truncateToolResult(input.text, INLINE_LIMIT) === input.text) {
      return { status: "inline", content: input.text, descriptor: null }
    }
    const descriptor = await fence(input.sessionId, () =>
      objects.publish({
        sessionId: input.sessionId,
        text: input.text,
        format: "text",
        source: { kind: "user_message", message_id: input.messageId }
      })
    )
    const handle = managedOutputHandle(descriptor)
    const preview = truncateToolResult(input.text, PREVIEW_LIMIT)
    const note = [
      "[Full user message saved as a managed object.]",
      `Reference: ${handle}`,
      `Bytes: ${descriptor.bytes}`,
      `Inspect the full message with blob.read/lines/grep(${JSON.stringify(handle)}, ...) in code_mode or file_read.`
    ].join("\n")
    return {
      status: "localized",
      content: `${preview}\n\n${note}`,
      descriptor
    }
  }

  const copyToSession: ManagedOutputWriter["copyToSession"] = async (input) => {
    const descriptor = await fence(input.sessionId, () => objects.attach(input))
    const slice = await objects.readSlice({
      sessionId: input.sessionId,
      ref: descriptor.ref,
      offset: 0,
      limit: PREVIEW_LIMIT.maxBytes
    })
    return { status: "localized", content: localizedPreview(slice.text, descriptor), descriptor }
  }

  const parsedJsonContainer = (text: string): unknown => {
    const trimmed = text.trimStart()
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined
    return parseJsonTextOrUndefined(text)
  }

  const spillPayload = (
    content: string,
    data: ToolResult["data"],
    oversizedContent: boolean,
    oversizedData: boolean
  ): {
    readonly text: string
    readonly format: "text" | "json"
    readonly meta: ManagedOutputSpill
  } => {
    const parsedContent = parsedJsonContainer(content)
    const compactJson =
      parsedContent !== undefined && JSON.stringify(parsedContent) === content
        ? parsedContent
        : undefined
    if (oversizedData && oversizedContent) {
      return compactJson !== undefined
        ? {
            text: JSON.stringify({ content: compactJson, data }, null, 2),
            format: "json",
            meta: { kind: SPILL_KIND.both, content_encoding: CONTENT_ENCODING.compactJson }
          }
        : {
            text: JSON.stringify({ content, data }, null, 2),
            format: "json",
            meta: { kind: SPILL_KIND.both, content_encoding: CONTENT_ENCODING.raw }
          }
    }
    if (oversizedData) {
      return {
        text: JSON.stringify(data, null, 2),
        format: "json",
        meta: { kind: SPILL_KIND.data }
      }
    }
    if (compactJson !== undefined) {
      return {
        text: JSON.stringify(compactJson, null, 2),
        format: "json",
        meta: { kind: SPILL_KIND.content, content_encoding: CONTENT_ENCODING.compactJson }
      }
    }
    return {
      text: content,
      format: parsedContent !== undefined ? "json" : "text",
      meta: { kind: SPILL_KIND.content, content_encoding: CONTENT_ENCODING.raw }
    }
  }

  const localizeToolResult: ManagedOutputWriter["localizeToolResult"] = async (input) => {
    const dataText = input.result.data == null ? null : JSON.stringify(input.result.data)
    const oversizedContent =
      truncateToolResult(input.result.content, INLINE_LIMIT) !== input.result.content
    const oversizedData =
      dataText !== null && Buffer.byteLength(dataText, "utf8") > MAX_INLINE_DATA_BYTES
    if (!oversizedContent && !oversizedData) return input.result
    const spill = spillPayload(
      input.result.content,
      input.result.data,
      oversizedContent,
      oversizedData
    )
    const localized = await localizeText({
      sessionId: input.sessionId,
      text: spill.text,
      source: input.source,
      format: spill.format,
      ...(input.reader === undefined ? {} : { reader: input.reader }),
      force: true
    })
    if (localized.descriptor === null)
      throw new Error("Managed-output publication did not return a descriptor")
    const descriptor = localized.descriptor
    const compactDescriptor = compactSourceRef(descriptor)
    if (compactDescriptor === null) throw new Error("Managed-output descriptor is invalid")
    const sourceRefs = compactSourceRefs(input.result.data?.["source_refs"])
    const hostRefs = compactSourceRefs(input.result.host?.["source_refs"]) ?? []
    const managedRef = {
      ...descriptor,
      provider: "arden",
      title: "Saved full output",
      use: "work"
    }
    return {
      ...input.result,
      content:
        oversizedData && !oversizedContent
          ? [input.result.content, descriptorText(descriptor, input.reader)].join("\n\n")
          : localized.content,
      preview: truncateToolResult(input.result.preview, LABEL_LIMIT),
      ...(oversizedData
        ? {
            data: spilledData(input.result.data ?? {}, {
              managed_output: compactDescriptor,
              ...(sourceRefs === undefined ? {} : { source_refs: sourceRefs })
            })
          }
        : {}),
      host: {
        ...input.result.host,
        managed_output: compactDescriptor,
        managed_output_spill: spill.meta,
        ...(input.reader === undefined ? {} : { managed_output_reader: input.reader }),
        source_refs: [...hostRefs, managedRef]
      }
    }
  }

  const hydrateToolResult: ManagedOutputWriter["hydrateToolResult"] = async (input) => {
    const descriptor = readManagedObjectDescriptor(input.result.host?.["managed_output"])
    if (descriptor === undefined) return input.result
    const spill = Option.getOrUndefined(
      decodeManagedOutputSpill(input.result.host?.["managed_output_spill"])
    )
    if (spill === undefined) return input.result
    const saved = await objects.read({ sessionId: input.sessionId, ref: descriptor.ref })
    switch (spill.kind) {
      case SPILL_KIND.content: {
        const encoding: ContentEncoding = spill.content_encoding ?? CONTENT_ENCODING.raw
        switch (encoding) {
          case CONTENT_ENCODING.raw:
            return {
              ...input.result,
              content: saved
            }
          case CONTENT_ENCODING.compactJson: {
            const parsed = parseJsonTextOrUndefined(saved)
            if (parsed === undefined) throw new Error("Managed-output content JSON is corrupt")
            return {
              ...input.result,
              content: JSON.stringify(parsed)
            }
          }
        }
      }
      case SPILL_KIND.data: {
        const parsed = parseJsonTextOrUndefined(saved)
        if (!isJsonObject(parsed)) throw new Error("Managed-output data payload is corrupt")
        const reader = input.result.host?.["managed_output_reader"]
        const suffix = `\n\n${descriptorText(
          descriptor,
          reader === null || reader === "exec_command" || reader === "code_mode"
            ? reader
            : "file_read"
        )}`
        const content = input.result.content.endsWith(suffix)
          ? input.result.content.slice(0, -suffix.length)
          : input.result.content
        return { ...input.result, content, data: parsed }
      }
      case SPILL_KIND.both: {
        const parsed = parseJsonTextOrUndefined(saved)
        if (!isJsonObject(parsed)) throw new Error("Managed-output combined payload is corrupt")
        const rawContent = parsed["content"]
        const rawData = parsed["data"]
        if (rawContent === undefined || !isJsonObject(rawData)) {
          throw new Error("Managed-output combined payload is corrupt")
        }
        const encoding: ContentEncoding = spill.content_encoding ?? CONTENT_ENCODING.raw
        switch (encoding) {
          case CONTENT_ENCODING.raw: {
            if (typeof rawContent !== "string") {
              throw new Error("Managed-output combined payload is corrupt")
            }
            return {
              ...input.result,
              content: rawContent,
              data: rawData
            }
          }
          case CONTENT_ENCODING.compactJson:
            return {
              ...input.result,
              content: JSON.stringify(rawContent),
              data: rawData
            }
        }
      }
    }
  }

  return {
    read: objects.read,
    meta: objects.meta,
    countLines: objects.countLines,
    readSlice: objects.readSlice,
    readLines: objects.readLines,
    grep: objects.grep,
    ownerDigests: objects.ownerDigests,
    resolve: objects.resolve,
    removeOwner: objects.removeOwner,
    collectDigest: objects.collectDigest,
    removeFromSession,
    size: objects.size,
    localizeText,
    localizeUserMessage,
    localizeToolResult,
    hydrateToolResult,
    copyToSession,
    grantToNewSession: async (input) => {
      let granted = false
      try {
        await fence(input.parentSessionId, async () => {
          await objects.grantToNewSession(input)
          granted = true
        })
      } catch (cause) {
        if (granted) await objects.removeOwner(input.childSessionId)
        throw cause
      }
    }
  }
}

export class ManagedOutputs extends Context.Service<ManagedOutputs, ManagedOutputWriter>()(
  "@arden-hq/server/tools/ManagedOutputs"
) {
  static layer(root: string): Layer.Layer<ManagedOutputs, never, ManagedOutputLifecycleStore> {
    return Layer.effect(
      ManagedOutputs,
      Effect.gen(function* () {
        const lifecycle = yield* ManagedOutputLifecycleStore
        return makeManagedOutputWriter(root, lifecycle)
      })
    )
  }
}
