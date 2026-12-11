import {
  resolveModelCapabilities,
  type ModelProvider,
  type ModelProviderSession,
  MODEL_PROVIDER_PROTOCOL
} from "@arden-hq/loop"
import { ProviderError } from "@arden-hq/loop/provider-kit"
import { Context, Effect, Layer, Semaphore, type Schema } from "effect"
import type { ModelProviderOptions } from "../config/options.js"
import { ModelCatalog, type ModelCatalogError } from "./catalog.js"
import type { ServerModels } from "./endpoints/chat.js"
import {
  decodeModelHostSource,
  MODEL_HOST_SOURCE,
  type ModelHost,
  type ModelHostSource
} from "./host.js"
import { ModelProviderService, type ModelRouteInput } from "./provider.js"

export class ModelProviderSwitch extends Context.Service<
  ModelProviderSwitch,
  {
    readonly replace: (
      next: ModelProviderOptions
    ) => Effect.Effect<void, Schema.SchemaError | ModelCatalogError>
    readonly replaceServers: (
      next: ReadonlyArray<ServerModels>
    ) => Effect.Effect<void, ModelCatalogError>
  }
>()("@arden-hq/server/models/ModelProviderSwitch") {
  static readonly layer = (initial: HostPart) =>
    Layer.effect(
      ModelProviderSwitch,
      Effect.gen(function* () {
        const catalog = yield* ModelCatalog
        const models = yield* ModelProviderService
        const permit = yield* Semaphore.make(1)
        let host = initial
        let servers: ReadonlyArray<ServerModels> = []
        const install = Effect.fn("ModelProviderSwitch.install")(function* () {
          const current = composed(host, servers)
          yield* catalog.replaceHost({ host: current.host, refresh: current.refresh })
          yield* models.replace(current.route)
        })
        const replace = Effect.fn("ModelProviderSwitch.replace")(function* (
          next: ModelProviderOptions
        ) {
          const source = yield* decodeModelHostSource(next.modelHost)
          yield* permit.withPermit(
            Effect.suspend(() => {
              host = {
                route: {
                  provider: next.provider,
                  planLimits: next.planLimits,
                  approvalReview: next.approvalReview,
                  transcription: next.transcription,
                  structuredOutputDialect: next.structuredOutputDialect
                },
                host: source,
                refresh: next.refreshModelHost
              }
              return install()
            })
          )
        })
        const replaceServers = (next: ReadonlyArray<ServerModels>) =>
          permit.withPermit(
            Effect.suspend(() => {
              servers = next
              return install()
            })
          )
        return ModelProviderSwitch.of({ replace, replaceServers })
      })
    )
}

export interface HostPart {
  readonly route: ModelRouteInput
  readonly host: ModelHostSource
  readonly refresh: (() => Promise<ModelHost>) | undefined
}

const composed = (part: HostPart, servers: ReadonlyArray<ServerModels>): HostPart => {
  if (servers.length === 0) return part
  const models = servers.flatMap((server) => server.models)
  const merge = (host: ModelHost): ModelHost => ({
    models: [...host.models, ...models],
    defaults:
      host.defaults.chatModelId === null && models[0] !== undefined
        ? { ...host.defaults, chatModelId: models[0].id }
        : host.defaults
  })
  const served = new Map(
    servers.flatMap((server) => server.models.map((model) => [model.id, server.provider] as const))
  )
  const refresh = part.refresh
  return {
    route: {
      ...part.route,
      provider: mixed(part.route.provider, served),
      planMeters: (model) => !served.has(model)
    },
    host: mergedSource(part.host, merge),
    refresh: refresh === undefined ? undefined : () => refresh().then(merge)
  }
}

const mergedSource = (
  source: ModelHostSource,
  merge: (host: ModelHost) => ModelHost
): ModelHostSource => {
  if (source.kind === MODEL_HOST_SOURCE.ready) return { kind: "ready", host: merge(source.host) }
  const host = source.host.then(merge)
  void host.catch(() => undefined)
  return { kind: "discovering", host }
}

const mixed = (
  host: ModelProvider | undefined,
  served: ReadonlyMap<string, ModelProvider>
): ModelProvider => {
  const pick = (model: string): ModelProvider => {
    const server = served.get(model)
    if (server !== undefined) return server
    if (host === undefined)
      throw new ProviderError(`No signed-in account or model server serves ${model}`, {
        code: "model_unavailable",
        retryable: false
      })
    return host
  }
  const hasSessionCapable =
    host?.openSession !== undefined ||
    [...served.values()].some((provider) => provider.openSession !== undefined)
  return {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: (model) => resolveModelCapabilities({ provider: pick(model), model }),
    stream: (request) => pick(request.model).stream(request),
    ...(!hasSessionCapable
      ? {}
      : {
          openSession: (): ModelProviderSession => {
            const sessions = new Map<ModelProvider, Promise<ModelProviderSession>>()
            const sessionFor = (target: ModelProvider): Promise<ModelProviderSession> => {
              const existing = sessions.get(target)
              if (existing !== undefined) return existing
              const open = target.openSession
              const created =
                open === undefined
                  ? Promise.resolve<ModelProviderSession>({
                      stream: target.stream,
                      close: () => undefined
                    })
                  : Promise.resolve(open()).then(
                      (session) => session ?? { stream: target.stream, close: () => undefined }
                    )
              sessions.set(target, created)
              return created
            }
            return {
              stream: async function* (request) {
                const target = pick(request.model)
                if (target.openSession === undefined) {
                  yield* await target.stream(request)
                  return
                }
                const session = await sessionFor(target)
                yield* await session.stream(request)
              },
              close: async () => {
                const opened = [...sessions.values()]
                sessions.clear()
                await Promise.all(
                  opened.map((pending) =>
                    pending.then(
                      (session) => session.close(),
                      () => undefined
                    )
                  )
                )
              }
            }
          }
        })
  }
}
