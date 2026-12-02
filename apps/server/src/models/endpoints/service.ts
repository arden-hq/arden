import {
  CHAT_ENDPOINT_AUTH,
  CHAT_ENDPOINT_SERVICE,
  MODEL_ENDPOINT_AUTH,
  MODEL_ENDPOINT_FORMAT,
  MODEL_ENDPOINT_HEALTH,
  MODEL_ENDPOINT_INPUT,
  MODEL_ENDPOINT_KIND,
  MODEL_ENDPOINT_RESULT,
  MODEL_ENDPOINT_SLOT,
  MODEL_ENDPOINT_SOURCE,
  PROVIDER_CAPABILITY,
  SEARCH_ENDPOINT_MODEL_ID,
  type ChatEndpointCheck,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type ChatModelEndpoint,
  type ModelEndpoint,
  type ModelEndpointCheck,
  type ModelEndpointDraft,
  type ModelEndpointKind,
  type ModelEndpointSaveResult,
  type ModelEndpointSlot,
  type ModelEndpoints as ModelEndpointsView
} from "@arden-hq/protocol/model-endpoints"
import { Context, DateTime, Duration, Effect, Layer, Schema, Semaphore } from "effect"
import {
  decodeVaultValue,
  readSecureDocument,
  requireVault,
  vaultOperation,
  writeSecureDocument,
  type CredentialVault,
  type SecureDocumentTarget
} from "../../credentials/vault.js"
import { checkGeminiEmbeddingEndpoint, geminiEmbeddingSource } from "../../embedding/gemini.js"
import { EmbeddingModels } from "../../embedding/models.js"
import {
  checkEmbeddingEndpoint,
  openAiCompatibleSource
} from "../../embedding/openai-compatible.js"
import {
  ModelEndpointStore,
  type EndpointHealth,
  type ModelEndpointSettings,
  type StoredChatEndpoint,
  type StoredEndpoint
} from "../../persistence/model-endpoints/store.js"
import { ModelProviderSwitch } from "../provider-switch.js"
import {
  chatGroups,
  checkChatEndpoint,
  discoverChatEndpoint,
  providerCapabilities,
  serverModels,
  takenFailure,
  untaken,
  type ChatEndpointTarget,
  type ChatServerIdentity,
  type TakenModels
} from "./chat.js"
import { runtimeFailure, type EndpointFailureReason } from "./failure.js"

interface ResolvedEndpoint extends Omit<StoredEndpoint, "dimensions" | "health"> {
  readonly secret: string
}

interface ChatEndpointRequest {
  readonly draft: ChatEndpointDraft
  readonly editing: string | undefined
}

export interface OpenAiRuntimeCredentials {
  readonly baseUrl: string
  readonly apiKey: string
}

const headersOf = (auth: StoredEndpoint["auth"], secret: string): Record<string, string> =>
  auth.kind === MODEL_ENDPOINT_AUTH.header
    ? { [auth.name]: secret }
    : { authorization: `Bearer ${secret}` }

const embeddingFormatForService = (
  service: StoredChatEndpoint["service"]
): StoredEndpoint["format"] | undefined => {
  switch (service) {
    case CHAT_ENDPOINT_SERVICE.openai:
    case CHAT_ENDPOINT_SERVICE.openrouter:
      return MODEL_ENDPOINT_FORMAT.openaiEmbeddings
    case CHAT_ENDPOINT_SERVICE.gemini:
      return MODEL_ENDPOINT_FORMAT.geminiEmbeddings
    case CHAT_ENDPOINT_SERVICE.anthropic:
    case CHAT_ENDPOINT_SERVICE.llamaCpp:
    case CHAT_ENDPOINT_SERVICE.custom:
      return undefined
  }
}

const nextHealth = (
  health: EndpointHealth,
  failure: EndpointFailureReason | undefined
): Effect.Effect<EndpointHealth | undefined> => {
  if (failure === undefined)
    return Effect.succeed(
      health.state === MODEL_ENDPOINT_HEALTH.works ? undefined : { state: "works" }
    )
  const reason = runtimeFailure(failure)
  if (health.state === MODEL_ENDPOINT_HEALTH.failing && health.reason === reason)
    return Effect.succeed(undefined)
  return DateTime.now.pipe(
    Effect.map((now): EndpointHealth => ({
      state: "failing",
      reason,
      since: DateTime.formatIso(now),
      message:
        reason === MODEL_ENDPOINT_RESULT.keyRefused
          ? "The service refused the key"
          : "The endpoint stopped answering"
    }))
  )
}

const modelView = (model: StoredChatEndpoint["models"][number]) => ({
  id: model.id,
  contextWindow: model.window,
  imageInput: model.compat.imageInput === true
})

const groupOf = (
  groups: ReturnType<typeof chatGroups>,
  id: string
): NonNullable<ReturnType<ReturnType<typeof chatGroups>["get"]>> => {
  const group = groups.get(id)
  if (group === undefined) throw new Error(`No group for model server ${id}`)
  return group
}

const chatView = (
  stored: StoredChatEndpoint,
  servers: ReadonlyArray<StoredChatEndpoint>
): ChatModelEndpoint => ({
  kind: "chat",
  id: stored.id,
  service: stored.service,
  baseUrl: stored.baseUrl,
  host: new URL(stored.baseUrl).host,
  group: groupOf(chatGroups(servers), stored.id).name,
  capabilities: providerCapabilities(stored.service),
  auth: stored.auth,
  models: stored.models.map(modelView),
  skipped: stored.skipped,
  health: stored.health
})

const endpointView = (kind: ModelEndpointKind, stored: StoredEndpoint): ModelEndpoint => ({
  kind,
  baseUrl: stored.baseUrl,
  format: stored.format,
  model: stored.model,
  input: stored.input,
  auth: stored.auth,
  health: stored.health
})

const slotView = (kind: ModelEndpointKind, stored: StoredEndpoint | null): ModelEndpointSlot =>
  stored === null
    ? { state: MODEL_ENDPOINT_SLOT.unset }
    : { state: MODEL_ENDPOINT_SLOT.saved, endpoint: endpointView(kind, stored) }

const viewAll = (saved: ModelEndpointSettings): ModelEndpointsView => ({
  search: slotView("search", saved.search),
  chat: saved.chat.map((stored) => chatView(stored, saved.chat))
})

const placed = <S extends ChatServerIdentity>(
  servers: ReadonlyArray<S>,
  server: S,
  order: ReadonlyArray<ChatServerIdentity> = servers
): ReadonlyArray<S> => {
  if (servers.some((saved) => saved.id === server.id))
    return servers.map((saved) => (saved.id === server.id ? server : saved))
  const at = order.findIndex((saved) => saved.id === server.id)
  if (at === -1) return [...servers, server]
  const before = new Set(order.slice(0, at).map((saved) => saved.id))
  const index = servers.filter((saved) => before.has(saved.id)).length
  return [...servers.slice(0, index), server, ...servers.slice(index)]
}

const takenBy = (
  servers: ReadonlyArray<StoredChatEndpoint>,
  editing: string | undefined
): TakenModels => {
  const groups = chatGroups(servers)
  return new Map(
    servers
      .filter((server) => server.id !== editing)
      .flatMap((server) =>
        server.models.map((model) => [model.id, groupOf(groups, server.id).name] as const)
      )
  )
}

const isSavedChat = (stored: StoredChatEndpoint, draft: ChatEndpointDraft): boolean =>
  stored.service === draft.service &&
  stored.baseUrl === draft.baseUrl &&
  (draft.service === CHAT_ENDPOINT_SERVICE.llamaCpp ||
    JSON.stringify(stored.models.map((model) => model.id)) === JSON.stringify(draft.models)) &&
  (draft.auth.kind === CHAT_ENDPOINT_AUTH.keep ||
    (draft.auth.kind === CHAT_ENDPOINT_AUTH.none && stored.auth.kind === CHAT_ENDPOINT_AUTH.none))

const chatHealthOf = (result: ChatEndpointCheck["result"]): EndpointFailureReason | undefined => {
  if (result === MODEL_ENDPOINT_RESULT.works) return undefined
  if (result === MODEL_ENDPOINT_RESULT.keyRefused || result === MODEL_ENDPOINT_RESULT.unreachable)
    return result
  return "wrong_format"
}

const chatTargetOf = (
  stored: StoredChatEndpoint,
  key: string | undefined,
  fetch: typeof globalThis.fetch
): ChatEndpointTarget =>
  stored.service === CHAT_ENDPOINT_SERVICE.llamaCpp
    ? { service: "llama.cpp", baseUrl: stored.baseUrl, key, fetch }
    : {
        service: stored.service,
        models: stored.models.map((model) => model.id),
        baseUrl: stored.baseUrl,
        key,
        fetch
      }

type SecretOwner = ModelEndpointKind | { readonly chat: string }

const secretTarget = (owner: SecretOwner): SecureDocumentTarget => {
  const name = typeof owner === "string" ? owner : `chat:${owner.chat}`
  return { documentKey: `model-endpoint:${name}`, binding: `model-endpoint:${name}:v1` }
}

const SecretDocumentSchema = Schema.Struct({ secret: Schema.NonEmptyString })

export class ModelEndpointsError extends Schema.TaggedError<ModelEndpointsError>()(
  "ModelEndpointsError",
  {
    reason: Schema.Literals(["invalid", "not_found", "storage"] as const),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export class ModelEndpoints extends Context.Service<
  ModelEndpoints,
  {
    readonly list: () => Effect.Effect<ModelEndpointsView, ModelEndpointsError>
    readonly openAiRuntime: () => OpenAiRuntimeCredentials | undefined
    readonly check: (
      kind: ModelEndpointKind,
      draft: ModelEndpointDraft
    ) => Effect.Effect<ModelEndpointCheck, ModelEndpointsError>
    readonly save: (
      kind: ModelEndpointKind,
      draft: ModelEndpointDraft
    ) => Effect.Effect<ModelEndpointSaveResult, ModelEndpointsError>
    readonly remove: (
      kind: ModelEndpointKind
    ) => Effect.Effect<ModelEndpointsView, ModelEndpointsError>
    readonly checkChat: (
      request: ChatEndpointRequest
    ) => Effect.Effect<ChatEndpointCheck, ModelEndpointsError>
    readonly saveChat: (
      request: ChatEndpointRequest
    ) => Effect.Effect<ChatEndpointSaveResult, ModelEndpointsError>
    readonly removeChat: (id: string) => Effect.Effect<ModelEndpointsView, ModelEndpointsError>
  }
>()("@arden-hq/server/models/endpoints/ModelEndpoints") {
  static readonly layer = (
    options: ModelEndpointsOptions
  ): Layer.Layer<
    ModelEndpoints,
    never,
    ModelEndpointStore | EmbeddingModels | ModelProviderSwitch
  > => Layer.effect(ModelEndpoints, make(options))
}

export interface ModelEndpointsOptions {
  readonly vault: CredentialVault | undefined
  readonly fetch: typeof globalThis.fetch
  readonly chatFetch: typeof globalThis.fetch
  readonly modelListChanged: () => void
}

interface CheckedEndpoint {
  readonly check: ModelEndpointCheck
  readonly dimensions: StoredEndpoint["dimensions"]
}

const make = Effect.fn("ModelEndpoints.make")(function* (options: ModelEndpointsOptions) {
  const store = yield* ModelEndpointStore
  const providerSwitch = yield* ModelProviderSwitch
  const models = yield* EmbeddingModels
  const revisions: Record<ModelEndpointKind, number> = { search: 0 }
  const chatRevisions = new Map<string, number>()
  const chatKeys = new Map<string, string>()
  let openAiState: OpenAiRuntimeCredentials | undefined
  const credentialLock = yield* Semaphore.make(1)
  const chatRevisionOf = (id: string) => chatRevisions.get(id) ?? 0

  const syncOpenAiRuntime = (servers: ReadonlyArray<StoredChatEndpoint>): void => {
    const found = servers.find((server) => server.service === CHAT_ENDPOINT_SERVICE.openai)
    const apiKey = found === undefined ? undefined : chatKeys.get(found.id)
    openAiState =
      found !== undefined && apiKey !== undefined ? { baseUrl: found.baseUrl, apiKey } : undefined
  }

  const storage = (message: string) => (cause: unknown) =>
    new ModelEndpointsError({ reason: "storage", message, cause })
  const invalid = (message: string) => new ModelEndpointsError({ reason: "invalid", message })
  const notFound = (message: string) => new ModelEndpointsError({ reason: "not_found", message })

  const settings = () =>
    store.settings().pipe(Effect.mapError(storage("Could not read model endpoint settings")))
  const update = (patch: Parameters<ModelEndpointStore["Service"]["updateSettings"]>[0]) =>
    store
      .updateSettings(patch)
      .pipe(Effect.mapError(storage("Could not save model endpoint settings")))

  const tryVault = <A>(message: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: storage(message) })
  const clearSecret = (owner: SecretOwner) =>
    tryVault("Could not delete the endpoint key", () =>
      vaultOperation("Could not delete the endpoint key", () =>
        requireVault(options.vault).clearDocument(secretTarget(owner))
      )
    )
  const readSecret = (owner: SecretOwner) =>
    tryVault("Could not read the endpoint key", async () => {
      const value = await readSecureDocument(options.vault, secretTarget(owner))
      if (value === null) return undefined
      return (
        await decodeVaultValue(SecretDocumentSchema, value, "The saved endpoint key is unreadable")
      ).secret
    })
  const writeSecret = (owner: SecretOwner, secret: string) =>
    tryVault("Could not save the endpoint key", () =>
      writeSecureDocument(options.vault, secretTarget(owner), { secret })
    )
  const readDocument = (owner: SecretOwner) =>
    tryVault("Could not read the endpoint key", () =>
      readSecureDocument(options.vault, secretTarget(owner))
    )
  const restoreDocument = (owner: SecretOwner, value: unknown | null) =>
    value === null
      ? clearSecret(owner)
      : tryVault("Could not restore the endpoint key", () =>
          writeSecureDocument(options.vault, secretTarget(owner), value)
        )

  const report = (
    kind: ModelEndpointKind,
    failure: EndpointFailureReason | undefined,
    revision: number
  ) =>
    credentialLock.withPermit(
      Effect.gen(function* () {
        if (revisions[kind] !== revision) return
        const stored = (yield* settings())[kind]
        if (stored === null) return
        const next = yield* nextHealth(stored.health, failure)
        if (next === undefined) return
        yield* update((current) =>
          current[kind] === null || revisions[kind] !== revision
            ? {}
            : { [kind]: { ...current[kind], health: next } }
        )
      })
    )

  const registerSearch = (stored: StoredEndpoint, secret: string) => {
    const revision = revisions.search
    if (stored.dimensions === null) return Effect.void
    const onHealth = (failure: { readonly reason: EndpointFailureReason } | undefined) =>
      report("search", failure?.reason, revision).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not record endpoint health", { kind: "search", cause })
        )
      )
    if (stored.format === MODEL_ENDPOINT_FORMAT.geminiEmbeddings) {
      return models.register(
        geminiEmbeddingSource(
          {
            modelId: SEARCH_ENDPOINT_MODEL_ID,
            baseUrl: stored.baseUrl,
            model: stored.model,
            apiKey: secret,
            fetch: options.fetch
          },
          stored.dimensions,
          onHealth
        )
      )
    }
    return models.register(
      openAiCompatibleSource(
        {
          modelId: SEARCH_ENDPOINT_MODEL_ID,
          baseUrl: stored.baseUrl,
          model: stored.model,
          headers: headersOf(stored.auth, secret),
          fetch: options.fetch
        },
        stored.dimensions,
        onHealth
      )
    )
  }

  const resolveUnlocked = Effect.fn("ModelEndpoints.resolve")(function* (
    kind: ModelEndpointKind,
    draft: ModelEndpointDraft
  ) {
    if (draft.source === MODEL_ENDPOINT_SOURCE.provider) {
      const provider = (yield* savedChats()).find((server) => server.id === draft.providerId)
      if (provider === undefined) return yield* notFound("No provider is saved with this id")
      const format = embeddingFormatForService(provider.service)
      if (
        format === undefined ||
        !providerCapabilities(provider.service).includes(PROVIDER_CAPABILITY.embeddings)
      )
        return yield* invalid(`${provider.service} does not provide search embeddings`)
      const secret = chatKeys.get(provider.id) ?? (yield* readSecret({ chat: provider.id }))
      if (secret === undefined) return yield* invalid("No key is saved for this provider")
      return {
        baseUrl: provider.baseUrl,
        format,
        model: draft.model,
        input: MODEL_ENDPOINT_INPUT.text,
        auth: { kind: "provider", providerId: provider.id },
        secret
      } satisfies ResolvedEndpoint
    }
    const isEmbeddingFormat =
      draft.format === MODEL_ENDPOINT_FORMAT.openaiEmbeddings ||
      draft.format === MODEL_ENDPOINT_FORMAT.geminiEmbeddings
    if ((kind === MODEL_ENDPOINT_KIND.search) !== isEmbeddingFormat)
      return yield* invalid(`The ${draft.format} format is not a ${kind} format`)
    if (kind === MODEL_ENDPOINT_KIND.search && draft.input !== MODEL_ENDPOINT_INPUT.text)
      return yield* invalid("A search endpoint reads text")
    const base = {
      baseUrl: draft.baseUrl,
      format: draft.format,
      model: draft.model,
      input: draft.input
    }
    if (draft.auth.kind === MODEL_ENDPOINT_AUTH.bearer)
      return {
        ...base,
        auth: { kind: "bearer" },
        secret: draft.auth.apiKey
      } satisfies ResolvedEndpoint
    if (draft.auth.kind === MODEL_ENDPOINT_AUTH.header)
      return {
        ...base,
        auth: { kind: "header", name: draft.auth.name },
        secret: draft.auth.value
      } satisfies ResolvedEndpoint
    const stored = (yield* settings())[kind]
    const secret = yield* readSecret(kind)
    if (
      stored === null ||
      stored.auth.kind === MODEL_ENDPOINT_AUTH.provider ||
      secret === undefined ||
      new URL(stored.baseUrl).origin !== new URL(draft.baseUrl).origin
    )
      return yield* invalid("No key is saved for this endpoint")
    return { ...base, auth: stored.auth, secret } satisfies ResolvedEndpoint
  })

  const runCheck = (endpoint: ResolvedEndpoint) => {
    const probe =
      endpoint.format === MODEL_ENDPOINT_FORMAT.geminiEmbeddings
        ? checkGeminiEmbeddingEndpoint({
            baseUrl: endpoint.baseUrl,
            model: endpoint.model,
            apiKey: endpoint.secret,
            fetch: options.fetch
          })
        : checkEmbeddingEndpoint({
            baseUrl: endpoint.baseUrl,
            model: endpoint.model,
            headers: headersOf(endpoint.auth, endpoint.secret),
            fetch: options.fetch
          })
    return probe.pipe(
      Effect.timed,
      Effect.map(([elapsed, dimensions]): CheckedEndpoint => ({
        check: { result: "works", input: "text", ms: Math.round(Duration.toMillis(elapsed)) },
        dimensions
      })),
      Effect.catch((error) =>
        Effect.succeed<CheckedEndpoint>({
          check: { result: error.reason, message: error.message },
          dimensions: null
        })
      )
    )
  }

  const check = Effect.fn("ModelEndpoints.check")(function* (
    kind: ModelEndpointKind,
    draft: ModelEndpointDraft
  ) {
    const revision = revisions[kind]
    const endpoint = yield* credentialLock.withPermit(resolveUnlocked(kind, draft))
    const result = (yield* runCheck(endpoint)).check
    const stored = (yield* settings())[kind]
    const matchesSaved =
      stored !== null &&
      ((draft.source === MODEL_ENDPOINT_SOURCE.provider &&
        stored.auth.kind === MODEL_ENDPOINT_AUTH.provider &&
        stored.auth.providerId === draft.providerId &&
        stored.model === draft.model) ||
        (draft.source === MODEL_ENDPOINT_SOURCE.custom &&
          draft.auth.kind === MODEL_ENDPOINT_AUTH.keep &&
          stored.baseUrl === draft.baseUrl &&
          stored.format === draft.format &&
          stored.model === draft.model))
    if (matchesSaved)
      yield* report(
        kind,
        result.result === MODEL_ENDPOINT_RESULT.works ? undefined : result.result,
        revision
      )
    return result
  })

  const save = Effect.fn("ModelEndpoints.save")(function* (
    kind: ModelEndpointKind,
    draft: ModelEndpointDraft
  ) {
    const endpoint = yield* credentialLock.withPermit(resolveUnlocked(kind, draft))
    const { check: result, dimensions } = yield* runCheck(endpoint)
    if (result.result !== MODEL_ENDPOINT_RESULT.works) return result
    const stored: StoredEndpoint = {
      baseUrl: endpoint.baseUrl,
      format: endpoint.format,
      model: endpoint.model,
      input: result.input,
      auth: endpoint.auth,
      dimensions,
      health: { state: "works" }
    }
    yield* credentialLock.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (draft.source === MODEL_ENDPOINT_SOURCE.provider) {
            const latest = yield* resolveUnlocked(kind, draft)
            if (latest.secret !== endpoint.secret)
              return yield* invalid("The saved provider key changed during Check")
            yield* update({ [kind]: stored })
            revisions[kind] += 1
            yield* clearSecret(kind).pipe(Effect.ignore)
          } else if (draft.auth.kind === MODEL_ENDPOINT_AUTH.keep) {
            const latest = yield* resolveUnlocked(kind, draft)
            if (
              latest.secret !== endpoint.secret ||
              latest.auth.kind !== endpoint.auth.kind ||
              (latest.auth.kind === MODEL_ENDPOINT_AUTH.header &&
                endpoint.auth.kind === MODEL_ENDPOINT_AUTH.header &&
                latest.auth.name !== endpoint.auth.name)
            )
              return yield* invalid("The saved endpoint key changed during Check")
            yield* update({ [kind]: stored })
            revisions[kind] += 1
          } else {
            const previous = yield* readDocument(kind)
            const previousStored = (yield* settings())[kind]
            yield* update({ [kind]: null })
            revisions[kind] += 1
            yield* writeSecret(kind, endpoint.secret).pipe(
              Effect.andThen(update({ [kind]: stored })),
              Effect.catch((cause) =>
                restoreDocument(kind, previous).pipe(
                  Effect.andThen(update({ [kind]: previousStored })),
                  Effect.andThen(Effect.fail(cause))
                )
              )
            )
          }
          if (kind === MODEL_ENDPOINT_KIND.search) yield* registerSearch(stored, endpoint.secret)
        })
      )
    )
    return {
      result: "saved",
      endpoint: endpointView(kind, stored)
    } satisfies ModelEndpointSaveResult
  })

  const remove = Effect.fn("ModelEndpoints.remove")(function* (kind: ModelEndpointKind) {
    const next = yield* credentialLock.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const previous = yield* readDocument(kind)
          const previousStored = (yield* settings())[kind]
          const next = yield* update({ [kind]: null })
          revisions[kind] += 1
          yield* clearSecret(kind).pipe(
            Effect.catch((cause) =>
              restoreDocument(kind, previous).pipe(
                Effect.andThen(update({ [kind]: previousStored })),
                Effect.andThen(Effect.fail(cause))
              )
            )
          )
          if (kind === MODEL_ENDPOINT_KIND.search)
            yield* models.unregister(SEARCH_ENDPOINT_MODEL_ID)
          return next
        })
      )
    )
    return viewAll(next)
  })

  const savedChats = () => settings().pipe(Effect.map((all) => all.chat))

  const findChat = Effect.fn("ChatEndpoint.findSaved")(function* (id: string) {
    const stored = (yield* savedChats()).find((server) => server.id === id)
    if (stored === undefined) return yield* notFound("No model server is saved with this id")
    return stored
  })

  const resolveChatUnlocked = Effect.fn("ChatEndpoint.resolve")(function* (
    request: ChatEndpointRequest
  ) {
    const { draft, editing } = request
    const base = { baseUrl: draft.baseUrl, fetch: options.chatFetch }
    const shape =
      draft.service === CHAT_ENDPOINT_SERVICE.llamaCpp
        ? { service: draft.service }
        : { service: draft.service, models: draft.models }
    const stored = editing === undefined ? undefined : yield* findChat(editing)
    if (draft.auth.kind === CHAT_ENDPOINT_AUTH.none)
      return { ...shape, ...base, key: undefined } satisfies ChatEndpointTarget
    if (draft.auth.kind === CHAT_ENDPOINT_AUTH.bearer)
      return { ...shape, ...base, key: draft.auth.apiKey } satisfies ChatEndpointTarget
    const key = stored === undefined ? undefined : yield* readSecret({ chat: stored.id })
    if (
      stored === undefined ||
      stored.auth.kind !== CHAT_ENDPOINT_AUTH.bearer ||
      key === undefined ||
      new URL(stored.baseUrl).origin !== new URL(draft.baseUrl).origin
    )
      return yield* invalid("No key is saved for this model server")
    return { ...shape, ...base, key } satisfies ChatEndpointTarget
  })

  const reportChat = (id: string, failure: EndpointFailureReason | undefined, seen: number) =>
    credentialLock.withPermit(
      Effect.gen(function* () {
        if (chatRevisionOf(id) !== seen) return
        const stored = (yield* savedChats()).find((server) => server.id === id)
        if (stored === undefined) return
        const next = yield* nextHealth(stored.health, failure)
        if (next === undefined) return
        yield* update((current) =>
          chatRevisionOf(id) !== seen
            ? {}
            : {
                chat: current.chat.map((server) =>
                  server.id === id ? { ...server, health: next } : server
                )
              }
        )
      })
    )

  const installChats = (servers: ReadonlyArray<StoredChatEndpoint>) => {
    syncOpenAiRuntime(servers)
    const groups = chatGroups(servers)
    return providerSwitch
      .replaceServers(
        servers.map((stored) => {
          const seen = chatRevisionOf(stored.id)
          return serverModels({
            stored,
            group: groupOf(groups, stored.id),
            key: chatKeys.get(stored.id),
            fetch: options.chatFetch,
            report: (failure) =>
              void Effect.runFork(
                reportChat(stored.id, failure, seen).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Could not record a model server's health", {
                      id: stored.id,
                      cause
                    })
                  )
                )
              )
          })
        })
      )
      .pipe(
        Effect.catch((cause) =>
          Effect.logError("The model servers' models could not be listed", { cause })
        )
      )
  }

  const replaceSavedChat = Effect.fn("ChatEndpoint.replaceSaved")(function* (
    id: string,
    stored: StoredChatEndpoint | undefined,
    key: string | undefined
  ) {
    const previousList = yield* savedChats()
    const previousStored = previousList.find((server) => server.id === id)
    const write = (next: StoredChatEndpoint | undefined) =>
      update((current) => ({
        chat:
          next === undefined
            ? current.chat.filter((server) => server.id !== id)
            : placed(current.chat, next, previousList)
      }))
    if (key === undefined && previousStored?.auth.kind !== CHAT_ENDPOINT_AUTH.bearer)
      return yield* write(stored)
    const owner = { chat: id }
    const previous = yield* readDocument(owner)
    yield* write(undefined)
    const written = key === undefined ? restoreDocument(owner, null) : writeSecret(owner, key)
    return yield* written.pipe(
      Effect.andThen(write(stored)),
      Effect.catch((cause) =>
        restoreDocument(owner, previous).pipe(
          Effect.andThen(write(previousStored)),
          Effect.andThen(Effect.fail(cause))
        )
      )
    )
  })

  const checkChat = Effect.fn("ChatEndpoint.check")(function* (request: ChatEndpointRequest) {
    const { draft, editing } = request
    const seen = editing === undefined ? 0 : chatRevisionOf(editing)
    const target = yield* credentialLock.withPermit(resolveChatUnlocked(request))
    const servers = yield* savedChats()
    const result = yield* Effect.promise(() =>
      checkChatEndpoint(target, { taken: takenBy(servers, editing) })
    )
    const stored = servers.find((server) => server.id === editing)
    if (stored !== undefined && isSavedChat(stored, draft))
      yield* reportChat(stored.id, chatHealthOf(result.result), seen)
    if (result.result !== MODEL_ENDPOINT_RESULT.works) return result
    const checked: ChatServerIdentity = {
      id: editing ?? "check",
      service: draft.service,
      baseUrl: draft.baseUrl
    }
    return {
      result: "works",
      host: new URL(draft.baseUrl).host,
      group: groupOf(chatGroups(placed(servers, checked)), checked.id).name,
      models: result.models.map(modelView),
      skipped: result.skipped,
      ms: result.ms
    } satisfies ChatEndpointCheck
  })

  const saveChat = Effect.fn("ChatEndpoint.save")(function* (request: ChatEndpointRequest) {
    const { draft, editing } = request
    const target = yield* credentialLock.withPermit(resolveChatUnlocked(request))
    const servers = yield* savedChats()
    const result = yield* Effect.promise(() =>
      checkChatEndpoint(target, { taken: takenBy(servers, editing) })
    )
    if (result.result !== MODEL_ENDPOINT_RESULT.works)
      return result satisfies ChatEndpointSaveResult
    const id = editing ?? crypto.randomUUID()
    const stored: StoredChatEndpoint = {
      id,
      service: draft.service,
      baseUrl: draft.baseUrl,
      auth: target.key === undefined ? { kind: "none" } : { kind: "bearer" },
      models: result.models,
      skipped: result.skipped,
      health: { state: "works" }
    }
    const written = yield* credentialLock.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (editing !== undefined) yield* findChat(editing)
          const clash = takenFailure(
            stored.models.map((model) => model.id),
            takenBy(yield* savedChats(), editing)
          )
          if (clash !== undefined) return { kind: "refused", clash } as const
          if (draft.auth.kind === CHAT_ENDPOINT_AUTH.keep) {
            const latest = yield* resolveChatUnlocked(request)
            if (latest.key !== target.key)
              return yield* invalid("The saved key changed during Check")
            yield* update((current) => ({ chat: placed(current.chat, stored) }))
          } else yield* replaceSavedChat(id, stored, target.key)
          if (target.key === undefined) chatKeys.delete(id)
          else chatKeys.set(id, target.key)
          chatRevisions.set(id, chatRevisionOf(id) + 1)
          const next = yield* savedChats()
          yield* installChats(next)
          const search = (yield* settings()).search
          if (
            search !== null &&
            search.auth.kind === MODEL_ENDPOINT_AUTH.provider &&
            search.auth.providerId === id &&
            target.key !== undefined
          ) {
            revisions.search += 1
            yield* registerSearch(search, target.key)
          }
          return { kind: "saved", servers: next } as const
        })
      )
    )
    if ("clash" in written) return written.clash satisfies ChatEndpointSaveResult
    options.modelListChanged()
    return {
      result: "saved",
      endpoint: chatView(stored, written.servers)
    } satisfies ChatEndpointSaveResult
  })

  const removeChat = Effect.fn("ChatEndpoint.remove")(function* (id: string) {
    const next = yield* credentialLock.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          yield* findChat(id)
          let next = yield* replaceSavedChat(id, undefined, undefined)
          chatKeys.delete(id)
          chatRevisions.set(id, chatRevisionOf(id) + 1)
          if (
            next.search !== null &&
            next.search.auth.kind === MODEL_ENDPOINT_AUTH.provider &&
            next.search.auth.providerId === id
          ) {
            next = yield* update({ search: null })
            revisions.search += 1
            yield* models.unregister(SEARCH_ENDPOINT_MODEL_ID)
          }
          yield* installChats(next.chat)
          return next
        })
      )
    )
    options.modelListChanged()
    return viewAll(next)
  })

  const reprobeChat = (stored: StoredChatEndpoint, key: string | undefined, seen: number) =>
    Effect.gen(function* () {
      const found = yield* Effect.promise(() =>
        discoverChatEndpoint(chatTargetOf(stored, key, options.chatFetch), new Map())
      )
      if (
        found.result === MODEL_ENDPOINT_RESULT.unreachable ||
        found.result === MODEL_ENDPOINT_RESULT.keyRefused
      )
        return yield* reportChat(stored.id, found.result, seen)
      if (found.result !== MODEL_ENDPOINT_RESULT.works)
        return yield* Effect.logWarning("A model server no longer offers its saved models", {
          id: stored.id,
          result: found.result
        })
      const changed = yield* credentialLock.withPermit(
        Effect.gen(function* () {
          const servers = yield* savedChats()
          const current = servers.find((server) => server.id === stored.id)
          if (chatRevisionOf(stored.id) !== seen || current === undefined) return false
          const kept = untaken(found, takenBy(servers, stored.id))
          if (kept === undefined)
            return yield* Effect.logWarning(
              "A model server now offers only models another server offers",
              { id: stored.id }
            ).pipe(Effect.as(false))
          const updated =
            JSON.stringify([kept.models, kept.skipped]) !==
            JSON.stringify([current.models, current.skipped])
          const health = (yield* nextHealth(current.health, undefined)) ?? current.health
          const next = { ...current, models: kept.models, skipped: kept.skipped, health }
          const all = yield* update((latest) => ({ chat: placed(latest.chat, next) }))
          if (updated) yield* installChats(all.chat)
          return updated
        })
      )
      if (changed) options.modelListChanged()
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not ask a model server again", { id: stored.id, cause })
      )
    )

  yield* Effect.gen(function* () {
    const servers = yield* savedChats()
    for (const stored of servers) {
      if (stored.auth.kind !== CHAT_ENDPOINT_AUTH.bearer) continue
      const key = yield* readSecret({ chat: stored.id })
      if (key === undefined)
        yield* Effect.logWarning("A model server's key is missing; its requests will be refused", {
          id: stored.id
        })
      else chatKeys.set(stored.id, key)
    }
    if (servers.length === 0) return
    yield* installChats(servers)
    for (const stored of servers)
      yield* Effect.forkScoped(
        reprobeChat(stored, chatKeys.get(stored.id), chatRevisionOf(stored.id))
      )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("The saved model servers could not be loaded", { cause })
    )
  )

  yield* Effect.gen(function* () {
    const stored = (yield* settings()).search
    if (stored === null) return
    const secret =
      stored.auth.kind === MODEL_ENDPOINT_AUTH.provider
        ? chatKeys.get(stored.auth.providerId)
        : yield* readSecret("search")
    if (secret !== undefined) yield* registerSearch(stored, secret)
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("The saved search endpoint could not be loaded", { cause })
    )
  )

  return ModelEndpoints.of({
    list: () => settings().pipe(Effect.map(viewAll)),
    openAiRuntime: () => openAiState,
    check,
    save,
    remove,
    checkChat,
    saveChat,
    removeChat
  })
})
