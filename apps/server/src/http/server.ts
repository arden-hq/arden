import { join } from "node:path"
import { ComputerService } from "../computer/service.js"
import { WorkerStatus } from "../automations/worker-status.js"
import { NodeHttpServer } from "@effect/platform-node"
import type { NodeServices } from "@effect/platform-node/NodeServices"
import type { ServeError } from "effect/unstable/http/HttpServerError"
import { Effect, Layer } from "effect"
import { HttpRouter, type Etag, type HttpPlatform, type HttpServer } from "effect/unstable/http"
import { createServer } from "node:http"
import { BrowserClient } from "../browser/service.js"
import { VaultKeys } from "../credentials/vault-keys.js"
import { cleanupRetiredLocalModelsLayer } from "../local-models/service.js"
import type { ServerConfigShape } from "../config/service.js"
import { ServerConfig } from "../config/service.js"
import { ChatEventStream } from "../chat/events.js"
import { ChatStop } from "../chat/chat-stop.js"
import { ChatMessage } from "../chat/message.js"
import { ChatHistory } from "../chat/history.js"
import { makeBuiltInChatRunners } from "../chat/runner/built-in.js"
import { idleCompactionRuntime } from "../context/idle-runtime.js"
import { ContextCompaction } from "../context/service.js"
import { EMPTY_MODEL_HOST_SOURCE, type ModelHostSource } from "../models/host.js"
import type { HostedServerOptions } from "../config/options.js"
import { StructuredCompletion } from "../models/structured-completion.js"
import { ModelEndpoints } from "../models/endpoints/service.js"
import { ModelProviderService } from "../models/provider.js"
import { PlanLimitNotices } from "../limits/notices.js"
import { ModelProviderSwitch } from "../models/provider-switch.js"
import { skillCatalogLayer } from "../skills/service.js"
import { storageMaintenanceLayer } from "../storage/service.js"
import { Memory } from "../memory/service.js"
import { mcpConnectionsLayer } from "../mcp/service.js"
import { googleConnectionsLayer } from "../google/service.js"
import { PersistenceWriteQueue } from "../persistence/write-queue.js"
import {
  prepareReleaseStorage,
  recoveredSqlitePersistenceLayer,
  type SqlitePersistenceOptions
} from "../runtime/persistence-layer.js"
import { SEND_MESSAGE_TOOL_NAME } from "../persistence/transcript/delivered-messages.js"
import { RegistryWorkflowHost, ServerToolRegistry } from "../tools/registry.js"
import {
  TOOL_PROFILE,
  toolAllowedByProfile,
  type InvalidToolProfileError
} from "../tools/tool-profile.js"
import { ManagedOutputs } from "../artifacts/managed-output/managed-output.js"
import { wikiLayer } from "../wiki/service.js"
import { automationWikiChangeSinkLayer } from "../automations/wiki-change-sink.js"
import { relayLayer } from "../relay/service.js"
import { AutomationRuntime, KeepAutomationsAtStartup } from "../automations/runtime.js"
import { AutomationTriggerProducersRuntime } from "../automations/trigger-producers-runtime.js"
import { CommunicationDeliveryRuntime } from "../continuity/delivery-runtime.js"
import { WorkArrivalsRuntime } from "../work/arrivals-runtime.js"
import { ReactionWakesRuntime } from "../chat/reaction-wakes-runtime.js"
import { signalsControlLayer } from "../signals/control.js"
import { signalRuntimeLayer } from "../signals/runtime.js"
import { capabilityOfferRuntime } from "../mcp/offer-runtime.js"
import { mcpChangeFeedRuntime } from "../mcp/change-feed.js"
import { makeLocalOnlyMiddleware } from "./middleware/local-only.js"
import { commandLineAccess } from "./middleware/command-line-access.js"
import { BootIdMiddleware, LifecycleMiddleware, RequestIdMiddleware } from "./middleware/core.js"
import { ServerLifecycle, serverLifecycleLayer } from "../runtime/lifecycle.js"
import { deliverySchedulerLayer } from "../runtime/delivery-scheduler.js"
import { rulesMoveLayer } from "../context/global-instructions.js"
import { BrowserProcedures } from "../browser/procedures/service.js"
import { BrowserProcedureRuntime } from "../browser/procedures/runtime.js"
import { ScriptRunner } from "../workflows/script-runner.js"
import { fileClock, ServerClock, systemClock } from "../runtime/clock.js"
import { TaskDoneCritic } from "../critic/task-done.js"
import { ScriptBoot } from "../workflows/script-boot.js"
import { DeferredCalls } from "../tools/deferred-calls.js"
import { ResearchWorkspace } from "../research/workspace.js"
import { ConversationArtifacts } from "../artifacts/conversation.js"
import { SessionFileCleanup } from "../storage/session-file-cleanup.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { BackfillStore } from "../persistence/backfills/store.js"
import { EventLoopMonitor } from "../runtime/event-loop-monitor.js"
import { DataRoot, dataRootLayer, type DataRootShape } from "../runtime/data-root.js"
import { TerminalSessions } from "../terminals/service.js"
import { TerminalNoticesRuntime } from "../terminals/notices.js"
import { ArchivePendingRuntime } from "../chat/archive-pending-runtime.js"
import { QueueDispatchRuntime, QueueHold } from "../chat/queue-dispatch-runtime.js"
import { SessionForkRecovery } from "../chat/session-fork.js"
import { FencedScriptsRuntime } from "../workflows/fenced-scripts-runtime.js"
import {
  takeRestartNotices,
  acknowledgeTerminalNotice,
  terminalsFile
} from "../terminals/restart-notices.js"
import type { StorageStartupError } from "../persistence/service.js"
import type { AutomationStoreError } from "../persistence/automations/store.js"
import type { WikiError } from "../wiki/errors.js"
import type { SkillError } from "../skills/errors.js"
import type { McpStoreError } from "../persistence/mcp/store.js"
import { AsideService } from "../aside/service.js"
import { healthRoutesLayer, serviceRoutesLayer } from "./routes/index.js"

export type ServerLayerOptions = Omit<HostedServerOptions, "modelHost"> & {
  readonly modelHost?: ModelHostSource | undefined
}

const composeServer = (
  config: ServerConfigShape,
  root: DataRootShape,
  options: ServerLayerOptions,
  record: SqlitePersistenceOptions["record"]
) => {
  const hostRoute = {
    provider: options.provider,
    structuredOutputDialect: options.structuredOutputDialect,
    planLimits: options.planLimits,
    approvalReview: options.approvalReview,
    transcription: options.transcription
  }
  const modelProvider = ModelProviderService.layer(hostRoute)
  const storage = recoveredSqlitePersistenceLayer({
    filename: root.databaseFile,
    dataDir: root.dir,
    managedOutputs: root.managedOutputs,
    conversations: root.conversations,
    record,
    models: options.modelHost,
    refreshModelHost: options.refreshModelHost
  }).pipe(Layer.provide(PersistenceWriteQueue.layer))
  const context = ContextCompaction.layer.pipe(
    Layer.provide(modelProvider),
    Layer.provide(storage),
    Layer.provide(Layer.succeed(ServerConfig, ServerConfig.of(config)))
  )
  const wiki = wikiLayer(root.wiki).pipe(
    Layer.provide(automationWikiChangeSinkLayer),
    Layer.provide(storage)
  )
  const skills = skillCatalogLayer(root.skills, { extraRoots: config.sharedSkillRoots })
  const rulesMove = rulesMoveLayer(root.globalInstructions).pipe(Layer.provide(wiki))
  const modelsRoot = join(root.dir, "models")
  const providerSwitch = ModelProviderSwitch.layer({
    route: hostRoute,
    host: options.modelHost ?? EMPTY_MODEL_HOST_SOURCE,
    refresh: options.refreshModelHost
  }).pipe(Layer.provide(modelProvider), Layer.provide(storage))
  const modelEndpoints = ModelEndpoints.layer({
    vault: options.credentialVault,
    chatFetch: globalThis.fetch,
    modelListChanged: options.onModelListChange ?? (() => undefined)
  }).pipe(Layer.provide(providerSwitch), Layer.provide(storage))
  const retiredLocalModelsCleanup = cleanupRetiredLocalModelsLayer({ root: modelsRoot })
  const artifacts = ConversationArtifacts.layer(root.conversations)
  const mcp = mcpConnectionsLayer(options.credentialVault).pipe(Layer.provide(storage))
  const google = googleConnectionsLayer({
    vault: options.credentialVault,
    oauthClient: options.googleOAuthClient
  })
  const signals = signalsControlLayer().pipe(
    Layer.provide(storage),
    Layer.provide(google),
    Layer.provide(mcp)
  )
  const browser = BrowserClient.layer(options.browserBroker).pipe(Layer.provide(storage))
  const vaultKeys = VaultKeys.layer(options.vaultKeys)
  const computer = ComputerService.layer({
    pauseFile: root.computerPause,
    installRoot: root.computer,
    onCursor: options.onComputerCursor
  })
  const completion = StructuredCompletion.layer.pipe(
    Layer.provide(modelProvider),
    Layer.provide(storage)
  )
  const research = ResearchWorkspace.layer(root.research)
  const outputs = ManagedOutputs.layer(root.managedOutputs).pipe(Layer.provide(storage))
  const workflows = ScriptRunner.layer.pipe(Layer.provide(outputs), Layer.provide(storage))
  const procedures = BrowserProcedures.layer.pipe(
    Layer.provide(completion),
    Layer.provide(workflows),
    Layer.provide(storage)
  )
  const cleanup = SessionFileCleanup.layer(root.uploads).pipe(
    Layer.provide(outputs),
    Layer.provide(artifacts),
    Layer.provide(storage)
  )
  const storageMaintenance = storageMaintenanceLayer({
    root: root.dir,
    databaseName: root.databaseName
  }).pipe(Layer.provide(storage), Layer.provide(artifacts), Layer.provide(cleanup))
  const workerStatus = WorkerStatus.layer
  const terminals = TerminalSessions.layer
  const tools = ServerToolRegistry.layer
    .pipe(
      Layer.provide(terminals),
      Layer.provide(modelProvider),
      Layer.provide(workerStatus),
      Layer.provide(completion),
      Layer.provide(TaskDoneCritic.layer.pipe(Layer.provide(completion))),
      Layer.provide(browser),
      Layer.provide(vaultKeys),
      Layer.provide(computer),
      Layer.provide(google),
      Layer.provide(mcp),
      Layer.provide(signals),
      Layer.provide(skills),
      Layer.provide(wiki)
    )
    .pipe(
      Layer.provide(workflows),
      Layer.provide(procedures),
      Layer.provide(research),
      Layer.provide(artifacts),
      Layer.provide(outputs),
      Layer.provide(storage),
      Layer.provide(Layer.succeed(ServerConfig, ServerConfig.of(config))),
      Layer.tap(() => Diagnostics.use((diagnostics) => diagnostics.startupPhase("tools_ready")))
    )
  const baseServices = Layer.mergeAll(
    modelProvider,
    workerStatus,
    storage,
    storageMaintenance,
    mcp,
    google,
    signals,
    browser,
    vaultKeys,
    computer,
    tools,
    RegistryWorkflowHost.pipe(Layer.provide(tools)),
    context,
    completion,
    modelEndpoints,
    wiki,
    skills,
    rulesMove,
    retiredLocalModelsCleanup,
    workflows,
    procedures,
    research,
    artifacts,
    outputs,
    cleanup,
    terminals,
    PlanLimitNotices.pipe(Layer.provide(modelProvider), Layer.provide(storage)),
    Layer.effectDiscard(
      Effect.gen(function* () {
        const backfills = yield* BackfillStore
        const lifecycle = yield* ServerLifecycle
        yield* lifecycle.background(Effect.sleep("10 seconds").pipe(Effect.andThen(backfills.run)))
      })
    ).pipe(Layer.provide(storage))
  ).pipe(
    Layer.tap(() => Diagnostics.use((diagnostics) => diagnostics.startupPhase("services_ready")))
  )
  const memory = Memory.layer().pipe(Layer.provide(baseServices))
  const services = Layer.merge(baseServices, memory)
  const message = Layer.unwrap(
    Effect.gen(function* () {
      const root = yield* DataRoot
      const compaction = yield* ContextCompaction
      const boot = {
        arrivals: () => takeRestartNotices(root.dir),
        acknowledgeArrival: (arrival: { readonly sessionId: string; readonly clientId: string }) =>
          acknowledgeTerminalNotice(terminalsFile(root.dir), arrival.sessionId, arrival.clientId),
        userFacing: config.userFacing,
        explicitMessagingEnabled:
          config.toolProfile.kind === TOOL_PROFILE.all ||
          toolAllowedByProfile(config.toolProfile, {
            name: SEND_MESSAGE_TOOL_NAME,
            source: "_chat",
            internalCatalog: false
          }),
        onInteractiveReplyComplete: (sessionId: string) => {
          compaction.idle.queue.promoteAfterReply(sessionId)
        }
      }
      if (options.runner !== undefined) {
        return ChatMessage.layer(
          { runner: options.runner },
          { ...boot, explicitMessagingEnabled: false }
        )
      }
      return ChatMessage.layer(
        {
          runnerFor: yield* makeBuiltInChatRunners({
            maxRunSteps: config.maxRunSteps,
            memoryEnabled: config.memory,
            userFacing: config.userFacing,
            workFolder: config.workFolder,
            clockFile: config.clockFile,
            contextVmMode: config.contextVmMode
          })
        },
        boot
      )
    })
  )
  const history = ChatHistory.modelLayer
  const chat = Layer.mergeAll(
    history,
    Layer.merge(
      ChatEventStream.layer.pipe(Layer.provide(history)),
      ChatStop.layer.pipe(Layer.provideMerge(message))
    ),
    QueueHold.layer
  ).pipe(Layer.provide(services))
  const automations = AutomationRuntime.layer.pipe(
    Layer.provide(Layer.succeed(KeepAutomationsAtStartup, options.keepAutomationsAtStartup)),
    Layer.provide(chat),
    Layer.provide(services)
  )
  const loopLayers = Layer.mergeAll(
    idleCompactionRuntime({ enabled: config.idleCompactionAfterMs > 0 }),
    EventLoopMonitor,
    WorkArrivalsRuntime,
    ReactionWakesRuntime,
    TerminalNoticesRuntime,
    ArchivePendingRuntime,
    QueueDispatchRuntime,
    SessionForkRecovery,
    FencedScriptsRuntime,
    BrowserProcedureRuntime,
    CommunicationDeliveryRuntime,
    AutomationTriggerProducersRuntime,
    signalRuntimeLayer({ power: options.power }),
    capabilityOfferRuntime,
    mcpChangeFeedRuntime
  ).pipe(Layer.provide(chat), Layer.provide(services))
  const workflowBoot = ScriptBoot.pipe(Layer.provide(chat), Layer.provide(services))
  const backgroundLoops = Layer.effectDiscard(
    Effect.gen(function* () {
      const lifecycle = yield* ServerLifecycle
      const automation = yield* AutomationRuntime
      yield* lifecycle.background(
        automation.awaitReady.pipe(
          Effect.andThen(Layer.build(Layer.merge(loopLayers, workflowBoot))),
          Effect.andThen(Effect.never)
        )
      )
    })
  ).pipe(Layer.provideMerge(automations))
  const deferredCalls = DeferredCalls.layer.pipe(Layer.provide(chat), Layer.provide(services))
  const aside = Layer.unwrap(
    Effect.gen(function* () {
      const endpoints = yield* ModelEndpoints
      return AsideService.layer({
        resolveApiKey: () => endpoints.openAiRuntime()?.apiKey,
        envApiKey: process.env["OPENAI_API_KEY"]
      })
    })
  ).pipe(Layer.provide(chat), Layer.provide(services))
  const runtime = Layer.mergeAll(chat, backgroundLoops, deferredCalls, aside)
  const transport = NodeHttpServer.layer(createServer, {
    host: config.hostname,
    port: config.port,
    disablePreemptiveShutdown: true
  })
  const relay = relayLayer({
    vault: options.credentialVault,
    localAccess: options.localAccess,
    power: options.power
  }).pipe(Layer.provide(transport), Layer.provide(storage))
  const apiRoutes = Layer.merge(
    healthRoutesLayer,
    serviceRoutesLayer.pipe(Layer.provide(relay), Layer.provide(runtime), Layer.provide(services))
  ).pipe(
    Layer.provide(commandLineAccess.pipe(Layer.provide(services))),
    Layer.provide(LifecycleMiddleware),
    Layer.provide(RequestIdMiddleware),
    Layer.provide(makeLocalOnlyMiddleware(options.localAccess)),
    Layer.provide(BootIdMiddleware)
  )
  const served = HttpRouter.serve(apiRoutes, {
    disableListenLog: true
  }).pipe(
    Layer.provide(transport),
    Layer.provide(Layer.succeed(ServerConfig, ServerConfig.of(config))),
    Layer.provide(modelProvider)
  )
  return Layer.mergeAll(transport, served, chat, providerSwitch)
}

export const serverLayer = (
  config: ServerConfigShape,
  options: ServerLayerOptions = {}
): Layer.Layer<
  | HttpServer.HttpServer
  | NodeServices
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | ChatMessage
  | QueueHold
  | ChatHistory
  | ChatEventStream
  | ChatStop
  | ModelProviderSwitch,
  | StorageStartupError
  | ServeError
  | AutomationStoreError
  | WikiError
  | SkillError
  | McpStoreError
  | InvalidToolProfileError
> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const root = yield* DataRoot
      const record =
        root.databaseName === null
          ? undefined
          : yield* prepareReleaseStorage(root.databaseFile, {
              appVersion: config.version,
              dataDir: root.dir
            })
      return composeServer(config, root, options, record)
    })
  ).pipe(
    Layer.provide(dataRootLayer(config.data)),
    Layer.provideMerge(serverLifecycleLayer),
    Layer.provideMerge(deliverySchedulerLayer),
    Layer.provide(
      Layer.succeed(
        ServerClock,
        config.clockFile === undefined ? systemClock : fileClock(config.clockFile)
      )
    )
  )
