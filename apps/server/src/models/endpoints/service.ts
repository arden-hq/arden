import {
  CHAT_ENDPOINT_AUTH,
  CHAT_ENDPOINT_SERVICE,
  MODEL_ENDPOINT_HEALTH,
  MODEL_ENDPOINT_RESULT,
  type ChatEndpointCheck,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type ChatModelEndpoint,
  type ModelEndpoints as ModelEndpointsView
} from "@arden-hq/protocol/model-endpoints"
import { Context, DateTime, Effect, Layer, Schema, Semaphore } from "effect"
import {
  decodeVaultValue,
  readSecureDocument,
  requireVault,
  vaultOperation,
  writeSecureDocument,
  type CredentialVault,
  type SecureDocumentTarget
} from "../../credentials/vault.js"
import {
  ModelEndpointStore,
  type EndpointHealth,
  type ModelEndpointSettings,
  type StoredChatEndpoint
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

interface ChatEndpointRequest {
  readonly draft: ChatEndpointDraft
  readonly editing: string | undefined
}

export interface OpenAiRuntimeCredentials {
  readonly baseUrl: string
  readonly apiKey: string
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

const viewAll = (saved: ModelEndpointSettings): ModelEndpointsView => ({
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

type SecretOwner = { readonly chat: string }

const secretTarget = (owner: SecretOwner): SecureDocumentTarget => {
  const name = `chat:${owner.chat}`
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
  ): Layer.Layer<ModelEndpoints, never, ModelEndpointStore | ModelProviderSwitch> =>
    Layer.effect(ModelEndpoints, make(options))
}

export interface ModelEndpointsOptions {
  readonly vault: CredentialVault | undefined
  readonly chatFetch: typeof globalThis.fetch
  readonly modelListChanged: () => void
}

const make = Effect.fn("ModelEndpoints.make")(function* (options: ModelEndpointsOptions) {
  const store = yield* ModelEndpointStore
  const providerSwitch = yield* ModelProviderSwitch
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
          const next = yield* replaceSavedChat(id, undefined, undefined)
          chatKeys.delete(id)
          chatRevisions.set(id, chatRevisionOf(id) + 1)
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

  return ModelEndpoints.of({
    list: () => settings().pipe(Effect.map(viewAll)),
    openAiRuntime: () => openAiState,
    checkChat,
    saveChat,
    removeChat
  })
})
