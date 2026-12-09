import {
  MODEL_PROVIDER_PROTOCOL,
  resolveModelCapabilities,
  type ModelProvider
} from "@arden-hq/loop"
import {
  GEMINI_THINKING_MODE,
  makeGoogleGeminiProvider,
  type GeminiThinkingMode
} from "@arden-hq/loop/providers/google-gemini"
import {
  interactionsCapabilities,
  makeGoogleInteractionsProvider,
  usesInteractionsApi
} from "@arden-hq/loop/providers/google-interactions"
import { ProviderError, unreachableMessage } from "@arden-hq/loop/provider-kit"
import { parseJsonBody } from "@arden-hq/protocol/common"
import { Option, Schema } from "effect"
import {
  DiscoveryError,
  UnreachableError,
  type DiscoveredModel,
  type DiscoveryInput
} from "../chat-completions/discovery.js"

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

const MAX_DISCOVERY_PAGES = 10
const MAX_DEFAULT_MODELS = 8
const MAX_SINGLE_HOP_OUTPUT_TOKENS = 65_536

const GeminiModelEntrySchema = Schema.Struct({
  name: Schema.NonEmptyString,
  inputTokenLimit: Schema.optionalKey(Schema.Number),
  outputTokenLimit: Schema.optionalKey(Schema.Number),
  supportedGenerationMethods: Schema.optionalKey(Schema.Array(Schema.String)),
  thinking: Schema.optionalKey(Schema.Boolean)
})
const GeminiModelsListSchema = Schema.Struct({
  models: Schema.Array(GeminiModelEntrySchema),
  nextPageToken: Schema.optionalKey(Schema.String)
})
const decodeGeminiModels = Schema.decodeUnknownOption(GeminiModelsListSchema)

const bareId = (name: string): string =>
  name.startsWith("models/") ? name.slice("models/".length) : name

const LEVEL_THINKING_GEMINI = /^gemini-(?:[3-9]|[1-9]\d)(?:\.|-|$)/u
const BUDGET_THINKING_GEMINI = /^gemini-2\.5/u
const EXCLUDED_CHAT_MODEL =
  /(?:embedding|tts|image|veo|imagen|aqa|transcribe|live|robotics|computer-use|customtools|omni|-latest$)/iu
const GEMINI_VERSION = /^gemini-(\d+)(?:\.(\d+))?(?:-|$)/u

const thinkingModeFor = (modelName: string, supportsThinking: boolean): GeminiThinkingMode => {
  if (LEVEL_THINKING_GEMINI.test(modelName)) return GEMINI_THINKING_MODE.level
  if (BUDGET_THINKING_GEMINI.test(modelName)) return GEMINI_THINKING_MODE.budget
  if (supportsThinking) return GEMINI_THINKING_MODE.level
  return GEMINI_THINKING_MODE.none
}

const effortsFor = (modelName: string, mode: GeminiThinkingMode): ReadonlyArray<string> => {
  if (usesInteractionsApi(modelName)) return interactionsCapabilities(modelName).thinkingLevels
  if (mode === GEMINI_THINKING_MODE.none) return []
  if (mode === GEMINI_THINKING_MODE.level) {
    const levels = interactionsCapabilities(modelName).thinkingLevels
    return levels.length > 0 ? levels : ["low", "medium", "high"]
  }
  const canDisable = !modelName.includes("-pro")
  return canDisable ? ["none", "low", "medium", "high"] : ["low", "medium", "high"]
}

const toDiscovered = (entry: typeof GeminiModelEntrySchema.Type): DiscoveredModel => {
  const modelName = bareId(entry.name)
  const mode = thinkingModeFor(modelName, entry.thinking === true)
  return {
    id: modelName,
    contextLimit:
      entry.inputTokenLimit !== undefined && entry.inputTokenLimit > 0
        ? Math.floor(entry.inputTokenLimit)
        : 1_048_576,
    outputCap:
      entry.outputTokenLimit !== undefined && entry.outputTokenLimit > 0
        ? Math.min(Math.floor(entry.outputTokenLimit), MAX_SINGLE_HOP_OUTPUT_TOKENS)
        : MAX_SINGLE_HOP_OUTPUT_TOKENS,
    reasoningEfforts: effortsFor(modelName, mode),
    compat: { imageInput: true, structuredOutput: "json_schema" }
  }
}

const versionRank = (modelName: string): readonly [number, number, number] => {
  const match = GEMINI_VERSION.exec(modelName)
  if (match === null) return [0, 0, 0]
  const major = Number(match[1])
  const minor = match[2] === undefined ? 0 : Number(match[2])
  const previewPenalty = modelName.includes("-preview") ? 0 : 1
  return [major, minor, previewPenalty]
}

const compareGeminiModels = (left: string, right: string): number => {
  const [leftMajor, leftMinor, leftStable] = versionRank(left)
  const [rightMajor, rightMinor, rightStable] = versionRank(right)
  if (leftMajor !== rightMajor) return rightMajor - leftMajor
  if (leftMinor !== rightMinor) return rightMinor - leftMinor
  if (leftStable !== rightStable) return rightStable - leftStable
  return left.localeCompare(right)
}

const selectDefaultModels = (modelNames: ReadonlyArray<string>): ReadonlyArray<string> => {
  const primary = modelNames
    .filter((modelName) => GEMINI_VERSION.test(modelName) && !EXCLUDED_CHAT_MODEL.test(modelName))
    .toSorted(compareGeminiModels)
    .slice(0, MAX_DEFAULT_MODELS)
  if (primary.length > 0) return primary
  return modelNames
    .filter((modelName) => /^gemini-/u.test(modelName) && !EXCLUDED_CHAT_MODEL.test(modelName))
    .slice(0, MAX_DEFAULT_MODELS)
}

const fetchGeminiModels = async (
  input: DiscoveryInput,
  apiKey: string
): Promise<ReadonlyArray<typeof GeminiModelEntrySchema.Type>> => {
  const all: Array<typeof GeminiModelEntrySchema.Type> = []
  let pageToken: string | undefined
  for (let page = 0; page < MAX_DISCOVERY_PAGES; page += 1) {
    const url = new URL(`${input.baseUrl}/models`)
    url.searchParams.set("pageSize", "100")
    if (pageToken !== undefined) url.searchParams.set("pageToken", pageToken)
    const target = url.toString()
    let response: Response
    try {
      response = await input.fetch(target, {
        headers: { "x-goog-api-key": apiKey },
        signal: input.signal
      })
    } catch (cause) {
      throw new UnreachableError(unreachableMessage(target, cause), { cause })
    }
    const body = await parseJsonBody(response).catch(() => undefined)
    const decoded = decodeGeminiModels(body)
    if (response.status !== 200 || Option.isNone(decoded))
      throw new DiscoveryError({ reason: "no_model_list", url: target, status: response.status })
    all.push(...decoded.value.models)
    if (decoded.value.nextPageToken === undefined || decoded.value.nextPageToken.length === 0) break
    pageToken = decoded.value.nextPageToken
  }
  return all
}

export const discoverGemini = async (
  input: DiscoveryInput,
  wanted: ReadonlyArray<string>,
  apiKey: string
): Promise<ReadonlyArray<DiscoveredModel>> => {
  const entries = await fetchGeminiModels(input, apiKey)
  const chatEntries = entries.filter((entry) =>
    (entry.supportedGenerationMethods ?? []).includes("generateContent")
  )
  const byId = new Map(chatEntries.map((entry) => [bareId(entry.name), entry] as const))
  const normalizedWanted = wanted.map(bareId)
  const chosen =
    normalizedWanted.length > 0 ? normalizedWanted : selectDefaultModels([...byId.keys()])
  if (chosen.length === 0) throw new DiscoveryError({ reason: "no_model" })
  const out: DiscoveredModel[] = []
  for (const id of chosen) {
    const match = byId.get(id)
    if (match === undefined) {
      throw new DiscoveryError({
        reason: "model_missing",
        server: "openrouter",
        model: id,
        listed: [...byId.keys()].slice(0, 12)
      })
    }
    out.push(toDiscovered(match))
  }
  return out
}

const isOfficialGeminiBaseUrl = (baseUrl: string): boolean =>
  baseUrl.replace(/\/+$/u, "") === GEMINI_BASE_URL

export const geminiProvider = (input: {
  readonly baseUrl: string
  readonly key: string | undefined
  readonly fetch: typeof globalThis.fetch
  readonly providerId: string
  readonly label?: string
  readonly models: ReadonlyArray<DiscoveredModel>
}): ModelProvider => {
  const auth = {
    headers: async () => {
      if (input.key === undefined)
        throw new ProviderError("No Gemini API key is saved", {
          code: "provider_auth",
          retryable: false
        })
      return { "x-goog-api-key": input.key }
    }
  }
  const allowInteractions = isOfficialGeminiBaseUrl(input.baseUrl)
  const providers = new Map(
    input.models.map((model) => [
      model.id,
      allowInteractions && usesInteractionsApi(model.id)
        ? makeGoogleInteractionsProvider({
            providerId: input.providerId,
            ...(input.label === undefined ? {} : { label: input.label }),
            baseUrl: input.baseUrl,
            fetch: input.fetch,
            auth,
            structuredOutput: true,
            imageInput: true
          })
        : makeGoogleGeminiProvider({
            providerId: input.providerId,
            ...(input.label === undefined ? {} : { label: input.label }),
            baseUrl: input.baseUrl,
            fetch: input.fetch,
            auth,
            thinkingMode: thinkingModeFor(model.id, model.reasoningEfforts.length > 0),
            structuredOutput: true,
            imageInput: true
          })
    ])
  )
  const pick = (model: string): ModelProvider => {
    const provider = providers.get(model)
    if (provider === undefined)
      throw new ProviderError(`No Gemini route for model ${model}`, {
        code: "model_unavailable",
        retryable: false
      })
    return provider
  }
  return {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: (model) => resolveModelCapabilities({ provider: pick(model), model }),
    stream: (request) => pick(request.model).stream(request)
  }
}
