import {
  SERVICE_TIER as LOOP_SERVICE_TIER,
  STRUCTURED_OUTPUT_SUPPORT,
  type ModelProvider
} from "@arden-hq/loop"
import { unreachableMessage } from "@arden-hq/loop/provider-kit"
import { parseJsonBody } from "@arden-hq/protocol/common"
import { SERVICE_TIER, type ServiceTier } from "@arden-hq/protocol/models"
import { Option, Schema } from "effect"
import type { TranscriptionSource } from "../../models/provider.js"
import {
  DiscoveryError,
  UnreachableError,
  type DiscoveredModel,
  type DiscoveryInput
} from "../chat-completions/discovery.js"
import { makeOpenAiResponsesProvider } from "../openai-responses/provider.js"

export const OPENAI_API_BASE_URL = "https://api.openai.com/v1"
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe"
const MAX_DEFAULT_MODELS = 8

const CHAT_MODEL_PREFIX = /^(?:gpt-\d|o\d)/u
const EXCLUDED_MODEL_FRAGMENT =
  /(?:audio|realtime|transcribe|tts|whisper|embedding|moderation|image|search|diarize|codex-mini|instruct)/iu
const DATED_SNAPSHOT = /-(?:\d{4}-\d{2}-\d{2}|\d{4})$/u
const GPT_VERSION = /^gpt-(\d+)(?:\.(\d+))?/u
const O_SERIES_VERSION = /^o(\d+)/u

const ModelsListSchema = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      created: Schema.optionalKey(Schema.Number)
    })
  )
})
const decodeModelsList = Schema.decodeUnknownOption(ModelsListSchema)

const TranscribeBodySchema = Schema.Struct({ text: Schema.String })
const decodeTranscribeBody = Schema.decodeUnknownOption(TranscribeBodySchema)

const LARGE_CONTEXT_MODEL = /^gpt-(?:[5-9]|[1-9]\d|4\.1)/u
const REASONING_MODEL = /^(?:gpt-(?:[5-9]|[1-9]\d)|o(?:[1-9]|[1-9]\d))/u
const FAST_TIER_MODEL = /^(?:gpt-(?:[5-9]|[1-9]\d|4\.1|4o)|o[3-9])/u
const NO_FAST_TIER_VARIANT = /-(?:nano|pro)(?:-|$)/u
const ULTRAFAST_TIER_MODEL =
  /^gpt-(?:6-astra|(?:6\.[1-9]\d*|(?:[7-9]|[1-9]\d)(?:\.\d+)?)-(?:astra|sol))(?:-\d{4}-\d{2}-\d{2})?$/u

export const openAiServiceTiers = (model: string): ReadonlyArray<ServiceTier> => {
  if (ULTRAFAST_TIER_MODEL.test(model))
    return [SERVICE_TIER.standard, SERVICE_TIER.fast, SERVICE_TIER.ultrafast]
  if (FAST_TIER_MODEL.test(model) && !NO_FAST_TIER_VARIANT.test(model))
    return [SERVICE_TIER.standard, SERVICE_TIER.fast]
  return []
}

const openAiModelMeta = (model: string): DiscoveredModel => ({
  id: model,
  contextLimit: LARGE_CONTEXT_MODEL.test(model) ? 400_000 : 128_000,
  outputCap: 32_768,
  reasoningEfforts: REASONING_MODEL.test(model) ? ["low", "medium", "high"] : [],
  serviceTiers: openAiServiceTiers(model),
  compat: { imageInput: true, structuredOutput: "json_schema" }
})

const openAiRank = (modelName: string): readonly [number, number, number] => {
  const gpt = GPT_VERSION.exec(modelName)
  if (gpt !== null) return [2, Number(gpt[1]), gpt[2] === undefined ? 0 : Number(gpt[2])]
  const oSeries = O_SERIES_VERSION.exec(modelName)
  if (oSeries !== null) return [1, Number(oSeries[1]), 0]
  return [0, 0, 0]
}

const selectDefaultModels = (
  entries: ReadonlyArray<{ readonly id: string; readonly created?: number }>
): ReadonlyArray<string> => {
  const candidates = entries.filter(
    (entry) => CHAT_MODEL_PREFIX.test(entry.id) && !EXCLUDED_MODEL_FRAGMENT.test(entry.id)
  )
  const canonical = candidates.filter((entry) => !DATED_SNAPSHOT.test(entry.id))
  const pool = canonical.length > 0 ? canonical : candidates
  return pool
    .toSorted((left, right) => {
      const [leftFamily, leftMajor, leftMinor] = openAiRank(left.id)
      const [rightFamily, rightMajor, rightMinor] = openAiRank(right.id)
      if (leftFamily !== rightFamily) return rightFamily - leftFamily
      if (leftMajor !== rightMajor) return rightMajor - leftMajor
      if (leftMinor !== rightMinor) return rightMinor - leftMinor
      const leftCreated = left.created ?? 0
      const rightCreated = right.created ?? 0
      if (leftCreated !== rightCreated) return rightCreated - leftCreated
      return left.id.localeCompare(right.id)
    })
    .map((entry) => entry.id)
    .slice(0, MAX_DEFAULT_MODELS)
}

export const discoverOpenAiApi = async (
  input: DiscoveryInput,
  wanted: ReadonlyArray<string>
): Promise<ReadonlyArray<DiscoveredModel>> => {
  const url = `${input.baseUrl}/models`
  let response: Response
  try {
    response = await input.fetch(url, { headers: input.headers, signal: input.signal })
  } catch (cause) {
    throw new UnreachableError(unreachableMessage(url, cause), { cause })
  }
  const body = await parseJsonBody(response).catch(() => undefined)
  const decoded = decodeModelsList(body)
  if (response.status !== 200 || Option.isNone(decoded))
    throw new DiscoveryError({ reason: "no_model_list", url, status: response.status })
  const entries = decoded.value.data
  const listed = entries.map((entry) => entry.id)
  const chosen = wanted.length > 0 ? wanted : selectDefaultModels(entries)
  if (chosen.length === 0) throw new DiscoveryError({ reason: "no_model" })
  const listedSet = new Set(listed)
  for (const id of chosen) {
    if (!listedSet.has(id)) {
      throw new DiscoveryError({
        reason: "model_missing",
        server: "openrouter",
        model: id,
        listed: listed.slice(0, 12)
      })
    }
  }
  return chosen.map(openAiModelMeta)
}

export const isOpenAiApiHost = (baseUrl: string): boolean => {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase()
    return hostname === "api.openai.com" || hostname.endsWith(".api.openai.com")
  } catch {
    return false
  }
}

export const openAiApiProvider = (input: {
  readonly baseUrl: string
  readonly key: string | undefined
  readonly fetch: typeof globalThis.fetch
  readonly providerId: string
  readonly label?: string
}): ModelProvider =>
  makeOpenAiResponsesProvider({
    baseUrl: input.baseUrl,
    providerId: input.providerId,
    ...(input.label === undefined ? {} : { label: input.label }),
    fetch: input.fetch,
    websocketPool: true,
    transport: (_model, serviceTier) =>
      serviceTier === LOOP_SERVICE_TIER.ultrafast || isOpenAiApiHost(input.baseUrl)
        ? "websocket"
        : "sse",
    credentials: {
      get: async () => {
        if (input.key === undefined) throw new Error("No OpenAI API key is saved")
        return { accessToken: input.key }
      }
    },
    capabilities: () => ({
      hostedTools: [],
      structuredOutput: STRUCTURED_OUTPUT_SUPPORT.native,
      asyncTools: "message",
      steering: "boundary",
      toolSearch: "client",
      imageInput: { limits: undefined }
    })
  })

const extensionOf = (mediaType: string): string => {
  switch (mediaType) {
    case "audio/ogg":
      return "ogg"
    case "audio/mp4":
      return "m4a"
    case "audio/mpeg":
      return "mp3"
    case "audio/wav":
      return "wav"
    default:
      return "webm"
  }
}

export const makeOpenAiApiTranscription = (input: {
  readonly baseUrl: string
  readonly key: string
  readonly fetch: typeof globalThis.fetch
}): TranscriptionSource => ({
  transcribe: async (audio, signal) => {
    const form = new FormData()
    const bytes = new Uint8Array(audio.bytes)
    form.append("model", TRANSCRIBE_MODEL)
    form.append(
      "file",
      new Blob([bytes], { type: audio.mediaType }),
      `dictation.${extensionOf(audio.mediaType)}`
    )
    const base = input.baseUrl.replace(/\/+$/u, "")
    const response = await input.fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.key}` },
      body: form,
      signal
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw new Error(
        `OpenAI transcription failed with status ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`
      )
    }
    const body = await parseJsonBody(response)
    const decoded = decodeTranscribeBody(body)
    if (Option.isNone(decoded)) throw new Error("OpenAI transcription returned an invalid body")
    return decoded.value.text
  }
})
