import { SERVICE_TIER as LOOP_SERVICE_TIER, STRUCTURED_OUTPUT_SUPPORT } from "@arden-hq/loop"
import { SERVICE_TIER } from "@arden-hq/protocol/models"
import type { ModelProviderOptions } from "../config/options.js"
import type { ModelDefinition, ModelHost } from "../models/host.js"
import {
  ANTHROPIC_BASE_URL,
  anthropicProvider,
  discoverAnthropic
} from "../providers/anthropic/route.js"
import {
  CHAT_COMPLETIONS_SERVER,
  DiscoveryError,
  UnreachableError,
  detectServer,
  discoverLlamaCpp,
  discoverOpenRouter,
  type ChatCompletionsServer,
  type DiscoveredModel,
  type DiscoveryInput
} from "../providers/chat-completions/discovery.js"
import {
  CHAT_COMPLETIONS_HOSTS,
  chatCompletionsDefinition,
  chatCompletionsProvider,
  connectionOf,
  contextOf,
  declaredModel,
  discoveryInput
} from "../providers/chat-completions/route.js"
import { GEMINI_BASE_URL, discoverGemini, geminiProvider } from "../providers/gemini/route.js"
import { openAiServiceTiers } from "../providers/openai-api/route.js"
import { CodexLoginError, signedInCredentials } from "../providers/openai-codex/cli-login.js"
import { makeOpenAiCodexRuntime } from "../providers/openai-codex/runtime.js"
import { isOpenAiApiHost } from "../providers/openai-api/route.js"
import {
  makeOpenAiResponsesProvider,
  type OpenAiCredentialSnapshot,
  type OpenAiCredentialSource
} from "../providers/openai-responses/provider.js"
import { requireServerFields, SERVE_PROVIDER, SettingsError, type Settings } from "./settings.js"

export class ProviderUnreachableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProviderUnreachableError"
  }
}

const discoveryFailure = (baseUrl: string, cause: unknown): unknown => {
  if (cause instanceof UnreachableError)
    return new ProviderUnreachableError(
      `The model server at ${baseUrl} (\`provider.baseUrl\`) did not answer: ${cause.message}`
    )
  return cause instanceof DiscoveryError ? new SettingsError(cause.message) : cause
}

const inherit = { modelId: null, reasoningEffort: null, serviceTier: null }

const fromEnv = (
  env: NodeJS.ProcessEnv,
  field: "apiKeyEnv" | "accessTokenEnv" | "accountIdEnv",
  name: string
): string => {
  const value = env[name]
  if (value === undefined || value.length === 0)
    throw new SettingsError(`Missing environment variable ${name}, named by \`provider.${field}\``)
  return value
}

const hostOf = (
  settings: Settings,
  chat: ModelDefinition,
  extra: ReadonlyArray<ModelDefinition>
): ModelHost => {
  const effort = settings.reasoningEffort
  if (effort !== undefined && !chat.reasoningEfforts.includes(effort))
    throw new SettingsError(`Reasoning effort is unavailable for ${chat.id}: ${effort}`)
  const tier = settings.serviceTier
  if (tier !== undefined && !(chat.serviceTiers ?? []).includes(tier))
    throw new SettingsError(`Speed is unavailable for ${chat.id}: ${tier}`)
  return {
    models: [chat, ...extra],
    defaults: {
      chatModelId: chat.id,
      reasoningEfforts: effort === undefined ? {} : { [chat.id]: effort },
      ...(tier === undefined ? {} : { serviceTiers: { [chat.id]: tier } }),
      roles: {
        background:
          settings.backgroundModel === undefined
            ? inherit
            : { modelId: settings.backgroundModel, reasoningEffort: null, serviceTier: null },
        helper:
          settings.helperModel === undefined
            ? inherit
            : { modelId: settings.helperModel, reasoningEffort: null, serviceTier: null },
        aside: inherit
      }
    }
  }
}

const loweredLimit = (settings: Settings, own: number): number => {
  const limit = settings.contextLimit
  if (limit !== undefined && limit > own)
    throw new SettingsError(`contextLimit ${limit} is above the model's own ${own}`)
  return limit ?? own
}

const declaredEfforts = (settings: Settings): ReadonlyArray<string> =>
  settings.reasoningEffort === undefined ? [] : [settings.reasoningEffort]

const discoverModels = async (
  settings: Settings,
  server: ChatCompletionsServer,
  input: DiscoveryInput
): Promise<ReadonlyArray<DiscoveredModel>> => {
  const wanted =
    settings.model === undefined ? undefined : [settings.model, ...(settings.extraModels ?? [])]
  try {
    if (server === CHAT_COMPLETIONS_SERVER.llamaCpp) return await discoverLlamaCpp(input, wanted)
    if (server === CHAT_COMPLETIONS_SERVER.openrouter)
      return await discoverOpenRouter(input, wanted ?? [])
    return (wanted ?? []).map((id) =>
      declaredModel({
        id,
        contextLimit: settings.contextLimit,
        reasoningEfforts: declaredEfforts(settings)
      })
    )
  } catch (cause) {
    throw discoveryFailure(input.baseUrl, cause)
  }
}

const definitionFor = (
  settings: Settings,
  server: ChatCompletionsServer,
  model: DiscoveredModel,
  isChat: boolean
): ModelDefinition => {
  const host = CHAT_COMPLETIONS_HOSTS[server]
  const limit = (() => {
    if (!isChat) return model.contextLimit
    if (model.contextLimit === undefined) return settings.contextLimit
    return loweredLimit(settings, model.contextLimit)
  })()
  if (limit === undefined)
    throw new SettingsError(
      `${host.name} does not report the context window of ${model.id}; set \`contextLimit\``
    )
  return chatCompletionsDefinition({ group: host, model, window: limit })
}

type ChatCompletionsProvider = Extract<
  NonNullable<Settings["provider"]>,
  { readonly kind: "chat-completions" }
>

const chatCompletionsRoute = async (
  settings: Settings,
  provider: ChatCompletionsProvider,
  { env, fetch }: ModelsForOptions
): Promise<ModelProviderOptions> => {
  const connection = connectionOf({
    baseUrl: provider.baseUrl,
    key:
      provider.apiKeyEnv === undefined ? undefined : fromEnv(env, "apiKeyEnv", provider.apiKeyEnv),
    fetch
  })
  const input = discoveryInput(connection, AbortSignal.timeout(15_000))
  let server = provider.server
  if (server === undefined) {
    try {
      server = await detectServer(input)
    } catch (cause) {
      throw discoveryFailure(input.baseUrl, cause)
    }
  }
  requireServerFields(settings, server)
  const [chat, ...extra] = await discoverModels(settings, server, input)
  if (chat === undefined) throw new Error("Discovery answered no model")
  return {
    provider: chatCompletionsProvider({
      connection,
      providerId: CHAT_COMPLETIONS_HOSTS[server].id,
      models: [chat, ...extra]
    }),
    modelHost: hostOf(
      settings,
      definitionFor(settings, server, chat, true),
      extra.map((model) => definitionFor(settings, server, model, false))
    )
  }
}

export interface ModelsForOptions {
  readonly env: NodeJS.ProcessEnv
  readonly fetch: typeof globalThis.fetch
}

export const modelsFor = async (
  settings: Settings,
  options: ModelsForOptions
): Promise<ModelProviderOptions> => {
  const provider = settings.provider ?? { kind: SERVE_PROVIDER.codexLogin }
  if (provider.kind === SERVE_PROVIDER.chatCompletions)
    return chatCompletionsRoute(settings, provider, options)
  const { env } = options
  if (provider.kind === SERVE_PROVIDER.anthropic) {
    const key = fromEnv(env, "apiKeyEnv", provider.apiKeyEnv)
    const baseUrl = (provider.baseUrl ?? ANTHROPIC_BASE_URL).replace(/\/+$/u, "")
    const wanted =
      settings.model === undefined ? [] : [settings.model, ...(settings.extraModels ?? [])]
    const discovered = await discoverAnthropic(
      { baseUrl, fetch: options.fetch, headers: {}, signal: AbortSignal.timeout(15_000) },
      wanted,
      key
    ).catch((cause) => {
      throw discoveryFailure(baseUrl, cause)
    })
    const [chat, ...extra] = discovered
    if (chat === undefined) throw new Error("Discovery answered no model")
    const group = { id: "anthropic", name: "Anthropic" }
    const def = (model: DiscoveredModel, isChat: boolean): ModelDefinition =>
      chatCompletionsDefinition({
        group,
        model,
        window: isChat
          ? loweredLimit(settings, model.contextLimit ?? 200_000)
          : (model.contextLimit ?? 200_000)
      })
    return {
      provider: anthropicProvider({
        baseUrl,
        key,
        fetch: options.fetch,
        providerId: group.id,
        models: discovered
      }),
      modelHost: hostOf(
        settings,
        def(chat, true),
        extra.map((model) => def(model, false))
      )
    }
  }
  if (provider.kind === SERVE_PROVIDER.gemini) {
    const key = fromEnv(env, "apiKeyEnv", provider.apiKeyEnv)
    const baseUrl = (provider.baseUrl ?? GEMINI_BASE_URL).replace(/\/+$/u, "")
    const wanted =
      settings.model === undefined ? [] : [settings.model, ...(settings.extraModels ?? [])]
    const discovered = await discoverGemini(
      { baseUrl, fetch: options.fetch, headers: {}, signal: AbortSignal.timeout(15_000) },
      wanted,
      key
    ).catch((cause) => {
      throw discoveryFailure(baseUrl, cause)
    })
    const [chat, ...extra] = discovered
    if (chat === undefined) throw new Error("Discovery answered no model")
    const group = { id: "gemini", name: "Gemini" }
    const def = (model: DiscoveredModel, isChat: boolean): ModelDefinition =>
      chatCompletionsDefinition({
        group,
        model,
        window: isChat
          ? loweredLimit(settings, model.contextLimit ?? 1_048_576)
          : (model.contextLimit ?? 1_048_576)
      })
    return {
      provider: geminiProvider({
        baseUrl,
        key,
        fetch: options.fetch,
        providerId: group.id,
        models: discovered
      }),
      modelHost: hostOf(
        settings,
        def(chat, true),
        extra.map((model) => def(model, false))
      )
    }
  }
  if (provider.kind === SERVE_PROVIDER.responses) {
    const credential = { accessToken: fromEnv(env, "apiKeyEnv", provider.apiKeyEnv) }
    const limit = settings.contextLimit as number
    const entry = (id: string): ModelDefinition => {
      const tiers = openAiServiceTiers(id)
      const declared =
        settings.serviceTier === undefined
          ? tiers
          : [...new Set([SERVICE_TIER.standard, ...tiers, settings.serviceTier])]
      return {
        id,
        name: id,
        provider: { id: "responses", name: "Responses API" },
        reasoningEfforts: declaredEfforts(settings),
        ...(declared.length === 0 ? {} : { serviceTiers: declared }),
        context: contextOf(limit)
      }
    }
    return {
      provider: makeOpenAiResponsesProvider({
        baseUrl: provider.baseUrl,
        websocketPool: true,
        transport: (_model, serviceTier) =>
          serviceTier === LOOP_SERVICE_TIER.ultrafast || isOpenAiApiHost(provider.baseUrl)
            ? "websocket"
            : "sse",
        credentials: { get: async () => credential },
        capabilities: () => ({
          hostedTools: ["web_search"],
          structuredOutput: STRUCTURED_OUTPUT_SUPPORT.native,
          asyncTools: "message",
          steering: "boundary",
          toolSearch: "client",
          imageInput: { limits: undefined }
        })
      }),
      modelHost: hostOf(
        settings,
        entry(settings.model as string),
        (settings.extraModels ?? []).map(entry)
      )
    }
  }
  let credentials: OpenAiCredentialSource
  let initialCredential: OpenAiCredentialSnapshot
  if (provider.kind === SERVE_PROVIDER.codex) {
    const account =
      provider.accountIdEnv === undefined
        ? undefined
        : fromEnv(env, "accountIdEnv", provider.accountIdEnv)
    initialCredential = {
      accessToken: fromEnv(env, "accessTokenEnv", provider.accessTokenEnv),
      ...(account === undefined ? {} : { headers: { "chatgpt-account-id": account } })
    }
    const fixed = initialCredential
    credentials = { get: async () => fixed }
  } else {
    credentials = signedInCredentials({ env })
    try {
      initialCredential = await credentials.get({ signal: AbortSignal.timeout(5_000) })
    } catch (cause) {
      if (cause instanceof CodexLoginError)
        throw new SettingsError(
          `No ChatGPT sign-in on this machine (run \`arden login\`): ${cause.message}`
        )
      throw cause
    }
  }
  const runtime = await makeOpenAiCodexRuntime({ credentials, initialCredential })
  if (runtime === null) throw new SettingsError("Codex account authentication failed")
  const modelHost = (() => {
    if (settings.model === undefined) return runtime.modelHost
    const find = (id: string): ModelDefinition => {
      const model = runtime.modelHost.models.find((entry) => entry.id === id)
      if (model === undefined)
        throw new SettingsError(`Model is unavailable in the Codex account: ${id}`)
      return model
    }
    const chat = find(settings.model)
    return hostOf(
      settings,
      { ...chat, context: contextOf(loweredLimit(settings, chat.context.hardLimit)) },
      (settings.extraModels ?? []).map(find)
    )
  })()
  return {
    provider: runtime.provider,
    modelHost,
    approvalReview: runtime.approvalReview,
    planLimits: runtime.planLimits,
    transcription: runtime.transcription,
    ...(settings.model === undefined ? { refreshModelHost: runtime.refreshModelHost } : {})
  }
}
