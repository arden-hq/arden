import {
  MODEL_PROVIDER_PROTOCOL,
  resolveModelCapabilities,
  type ModelProvider
} from "@arden-hq/loop"
import {
  ANTHROPIC_THINKING_MODE,
  anthropicThinkingMode,
  hasMandatoryThinking,
  makeAnthropicMessagesProvider,
  supportsFastMode
} from "@arden-hq/loop/providers/anthropic-messages"
import { ProviderError, unreachableMessage } from "@arden-hq/loop/provider-kit"
import { parseJsonBody } from "@arden-hq/protocol/common"
import { SERVICE_TIER, type ServiceTier } from "@arden-hq/protocol/models"
import { Effect, Option, Schema } from "effect"
import {
  DiscoveryError,
  UnreachableError,
  type DiscoveredModel,
  type DiscoveryInput
} from "../chat-completions/discovery.js"

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1"
const ANTHROPIC_VERSION = "2023-06-01"
const MAX_DEFAULT_MODELS = 8

const ModelsListSchema = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      created_at: Schema.optionalKey(Schema.String),
      max_input_tokens: Schema.optionalKey(Schema.Number),
      max_tokens: Schema.optionalKey(Schema.Number)
    })
  )
})
const decodeModelsList = Schema.decodeUnknownOption(ModelsListSchema)

export const anthropicReasoningEfforts = (modelName: string): ReadonlyArray<string> => {
  if (anthropicThinkingMode(modelName) === ANTHROPIC_THINKING_MODE.none) return []
  return hasMandatoryThinking(modelName)
    ? ["low", "medium", "high", "max"]
    : ["none", "low", "medium", "high", "max"]
}

export const anthropicServiceTiers = (modelName: string): ReadonlyArray<ServiceTier> =>
  supportsFastMode(modelName) ? [SERVICE_TIER.standard, SERVICE_TIER.fast] : []

const toDiscovered = (entry: {
  readonly id: string
  readonly max_input_tokens?: number
  readonly max_tokens?: number
}): DiscoveredModel => ({
  id: entry.id,
  contextLimit:
    entry.max_input_tokens !== undefined && entry.max_input_tokens > 0
      ? Math.floor(entry.max_input_tokens)
      : 200_000,
  outputCap:
    entry.max_tokens !== undefined && entry.max_tokens > 0 ? Math.floor(entry.max_tokens) : 16_384,
  reasoningEfforts: anthropicReasoningEfforts(entry.id),
  serviceTiers: anthropicServiceTiers(entry.id),
  compat: { imageInput: true, structuredOutput: "json_schema" }
})

const CLAUDE_MODEL = /^claude-/u

const createdMs = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

const selectDefaultModels = (
  entries: ReadonlyArray<{ readonly id: string; readonly created_at?: string }>
): ReadonlyArray<string> =>
  entries
    .filter((entry) => CLAUDE_MODEL.test(entry.id))
    .map((entry, index) => ({ id: entry.id, created: createdMs(entry.created_at), index }))
    .toSorted((left, right) => {
      if (
        left.created !== undefined &&
        right.created !== undefined &&
        left.created !== right.created
      )
        return right.created - left.created
      return left.index - right.index
    })
    .map((entry) => entry.id)
    .slice(0, MAX_DEFAULT_MODELS)

export const discoverAnthropic = async (
  input: DiscoveryInput,
  wanted: ReadonlyArray<string>,
  apiKey: string
): Promise<ReadonlyArray<DiscoveredModel>> => {
  const url = `${input.baseUrl}/models?limit=100`
  let response: Response
  try {
    response = await input.fetch(url, {
      headers: { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      signal: input.signal
    })
  } catch (cause) {
    throw new UnreachableError(unreachableMessage(url, cause), { cause })
  }
  const body = await parseJsonBody(response).catch(() => undefined)
  const decoded = decodeModelsList(body)
  if (response.status !== 200 || Option.isNone(decoded))
    throw new DiscoveryError({ reason: "no_model_list", url, status: response.status })
  const entries = decoded.value.data
  const byId = new Map(entries.map((entry) => [entry.id, entry] as const))
  const chosen = wanted.length > 0 ? wanted : selectDefaultModels(entries)
  if (chosen.length === 0) throw new DiscoveryError({ reason: "no_model" })
  const out: DiscoveredModel[] = []
  for (const id of chosen) {
    const match = byId.get(id)
    if (match === undefined) {
      throw new DiscoveryError({
        reason: "model_missing",
        server: "openrouter",
        model: id,
        listed: entries.map((entry) => entry.id).slice(0, 12)
      })
    }
    out.push(toDiscovered(match))
  }
  return out
}

export const anthropicProvider = (input: {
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
        throw new ProviderError("No Anthropic API key is saved", {
          code: "provider_auth",
          retryable: false
        })
      return { "x-api-key": input.key }
    }
  }
  const providers = new Map(
    input.models.map((model) => [
      model.id,
      makeAnthropicMessagesProvider({
        providerId: input.providerId,
        ...(input.label === undefined ? {} : { label: input.label }),
        baseUrl: input.baseUrl,
        fetch: input.fetch,
        auth,
        thinkingMode: anthropicThinkingMode(model.id),
        structuredOutput: true,
        imageInput: true,
        onThinkingDropped: (drops) => {
          Effect.runSync(
            Effect.logWarning("Anthropic dropped thinking blocks", {
              providerId: input.providerId,
              model: model.id,
              count: drops.length,
              drops
            })
          )
        }
      })
    ])
  )
  const pick = (model: string): ModelProvider => {
    const provider = providers.get(model)
    if (provider === undefined)
      throw new ProviderError(`No Anthropic route for model ${model}`, {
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
