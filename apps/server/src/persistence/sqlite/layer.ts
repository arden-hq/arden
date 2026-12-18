import { stat, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SQLITE_MEMORY_FILENAME, SQLITE_SEARCH_FILENAME } from "./deps.js"
import { OwnerPresenceStore } from "../presence/store.js"
import { makeOwnerPresenceStore } from "./owner-update.js"
import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { Reactivity } from "effect/unstable/reactivity"
import { makeJournalRuntime } from "@arden-hq/journal/effect"
import { ChatEventStore } from "../events/store.js"
import { SpaceStore } from "../spaces/store.js"
import { WorkStore } from "../work/store.js"
import { CommunicationStore } from "../continuity/store.js"
import { PostStore } from "../posts/store.js"
import { ChatWriteStore } from "../chat/store.js"
import { TodoStore } from "../todos/store.js"
import { MailStore } from "../mail/store.js"
import { makeMailStore } from "./mail.js"
import { AnswerBlockStore } from "../answer-blocks/store.js"
import { MessageReactionStore } from "../reactions/store.js"
import { SummaryStore } from "../summaries/store.js"
import { InboxStore } from "../inbox/store.js"
import { ToolExecutionStore } from "../tools/store.js"
import { ToolHistoryQueries } from "../tools/history-queries.js"
import { SessionQueries } from "../sessions/queries.js"
import { SessionStore } from "../sessions/store.js"
import { SessionLifecycleEvents } from "../sessions/events.js"
import { makeSessionLifecycleEvents } from "./lifecycle-events.js"
import { SessionReadState } from "../sessions/read-state.js"
import { TranscriptQueries } from "../transcript/queries.js"
import { SessionTurnQueries } from "../turns/queries.js"
import { RunQueries } from "../runs/queries.js"
import { makeChatEventStore } from "./events.js"
import { makeSpaceStore } from "./spaces.js"
import { makeWorkStore } from "./work.js"
import { CapabilityOfferStore } from "../capability-offers/store.js"
import { ConnectionItemStore } from "../connections/store.js"
import { SignalSwitchStore } from "../connections/switches.js"
import { AppleAppsStore } from "../apple-apps/store.js"
import { HealthStore } from "../health/store.js"
import { makeAppleAppsStore } from "./apple-apps.js"
import { makeConnectionItemStore } from "./connection-items.js"
import { makeHealthStore } from "./health.js"
import { makeSignalSwitchStore } from "./signal-switches.js"
import { makeCommunicationStore } from "./continuity.js"
import { makePostStore } from "./run-post.js"
import { makeRunQueries } from "./runs.js"
import { makeSessionQueries } from "./session-queries.js"
import { makeSessionStore } from "./sessions.js"
import { makeSessionReadState } from "./session-rows.js"
import { makeTranscriptQueries } from "./transcript.js"
import { makeSessionTurnQueries } from "./turns.js"
import { makeChatWriteStore } from "./chat.js"
import { makeTodoStore } from "./todos.js"
import { makeAnswerBlockStore } from "./chat-events.js"
import { makeMessageReactionStore } from "./message-reactions.js"
import { makeInboxStore } from "./inbox.js"
import { makeToolStores } from "./tools.js"
import { ApprovalPolicyStore } from "../permissions/approval-policy.js"
import { DeferredToolCalls } from "../tools/deferred.js"
import { makeDeferredToolCalls } from "./tool-approval-resolve.js"
import { PermissionRules } from "../permissions/rules.js"
import { makeCapabilityOfferStore, makePermissionRules } from "./permission-rules.js"
import { PersistenceWriteQueue } from "../write-queue.js"
import { BackfillStore } from "../backfills/store.js"
import { makeBackfillRuntime } from "./backfills/runtime.js"
import { interruptActiveChatRunsAfterRestart } from "./recovery.js"
import { ModelStore } from "../models/store.js"
import { makeModelDefaultsSeed, makeModelStore } from "./models.js"
import { ModelCatalog, makeModelCatalog } from "../../models/catalog.js"
import { ChatRules } from "../chat/rules.js"
import { ContextCompactionStore } from "../compaction/store.js"
import { makeContextCompactionStore, makeSummaryStore } from "./compaction.js"
import { ContextVmStore } from "../context-vm/store.js"
import { makeContextVmStore } from "./context-vm.js"
import { ScriptDurability, ScriptSessionKv } from "../scripts/durable.js"
import { TerminalNoticeStore } from "../terminals/store.js"
import { makeTerminalNoticeStore } from "./terminal-notices.js"
import { makeScriptDurability, makeScriptSessionKv } from "./script-durable.js"
import { AutomationEventHandlers } from "../automations/event-handlers.js"
import { makeAutomationEventHandlers } from "./automation-event-handlers.js"
import { TaskDoneDossiers } from "../work/task-done.js"
import { makeTaskDoneDossiers } from "./task-done-dossier.js"
import type { ModelHost, ModelHostSource } from "../../models/host.js"
import { ReaderPositions } from "../reader-position.js"
import { makeReaderPositions } from "./recorded-history.js"
import { AutomationCatalog } from "../automations/catalog.js"
import { AutomationRules } from "../automations/model.js"
import { WikiEventOutbox } from "../automations/wiki-event-outbox.js"
import { DayActivity } from "../automations/day-activity.js"
import { AutomationHandlerItems } from "../automations/handler-items.js"
import { AutomationTriggers } from "../automations/triggers.js"
import { AutomationQueue } from "../automations/queue.js"
import { makeAutomationStores } from "./automations.js"
import { MemoryCaptureStore } from "../memory/store.js"
import { makeMemoryCaptureStore } from "./memory.js"
import { WikiReadStore } from "../wiki-reads/store.js"
import { makeWikiReadStore } from "./wiki-reads.js"
import { McpStore } from "../mcp/store.js"
import { makeMcpStore } from "./mcp.js"
import { PermissionStore } from "../permissions/store.js"
import { makeApprovalPolicyStore, makePermissionStore } from "./permissions.js"
import { StoragePolicyStore } from "../storage/store.js"
import { makeStoragePolicyStore, makeStorageSessionStore } from "./storage.js"
import { StorageSessionStore } from "../storage/session-store.js"
import { compactExpiredAgentSessions } from "./agent-retention.js"
import { trimJournals } from "./journal-retention.js"
import { IntelligenceSettingsStore, LimitSettingsStore } from "../settings/store.js"
import {
  makeIntelligenceSettingsStore,
  makeLimitSettingsStore,
  makeModelEndpointStore
} from "./settings-document.js"
import { ModelEndpointStore } from "../model-endpoints/store.js"
import { UsageStore } from "../usage/store.js"
import { BrowserProcedureStore } from "../browser-procedures/store.js"
import { makeBrowserProcedureStore } from "./browser-procedures.js"
import { DriveUploadStore } from "../drive-uploads/store.js"
import { makeUsageStore } from "./usage.js"
import { RelayStore } from "../relay/store.js"
import { makeRelayStore } from "./relay.js"
import { ScriptStore } from "../scripts/store.js"
import { SavedScriptStore } from "../scripts/saved-store.js"
import { makeSavedScriptStore } from "./saved-scripts.js"
import { makeScriptResults, makeScriptStore } from "./script-store.js"
import { ScriptResults } from "../scripts/results.js"
import { ScriptJournal } from "../scripts/journal.js"
import { makeScriptJournal } from "./script-journal.js"
import { Persistence, StorageStartupError } from "../service.js"
import { makeWriter, READER_CONNECTIONS, type PersistenceDeps } from "./deps.js"
import { installCapture } from "./tells/capture.js"
import { makeTellAtCommit } from "./tells/tell.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { sqliteWriterLayer } from "./writer-client.js"
import { makeSqliteThreadClient } from "@arden-hq/sqlite-thread"
import { ManagedOutputLifecycleStore } from "../managed-output/lifecycle-store.js"
import {
  makeDriveUploadStore,
  makeManagedOutputLifecycleStore
} from "./managed-output-lifecycle.js"
import { makeArtifactNames } from "../artifact-names.js"
import {
  makeToolResultObjects,
  type ToolResultObjectStore
} from "../managed-output/tool-result-objects.js"
import { Diagnostics } from "../../runtime/diagnostics.js"
import {
  initError,
  initializeSchema,
  migrateAtStartup,
  recordDataVersion,
  type ReleaseStorage
} from "./schema-init.js"

export interface SqlitePersistenceOptions {
  readonly filename: string
  readonly models?: ModelHostSource | undefined
  readonly refreshModelHost?: (() => Promise<ModelHost>) | undefined
  readonly record?: { readonly storage: ReleaseStorage; readonly version: string } | undefined
  readonly dataDir: string | null
  readonly managedOutputs?: string | undefined
  readonly conversations?: string | undefined
}

interface BuiltStores {
  readonly filename: string
  readonly dataDir: string | null
  readonly deps: PersistenceDeps
  readonly writes: PersistenceWriteQueue["Service"]
  readonly automationRules: AutomationRules["Service"]
  readonly chatRules: ChatRules["Service"]
  readonly catalog: ModelCatalog["Service"]
  readonly intelligence: IntelligenceSettingsStore["Service"]
  readonly limits: LimitSettingsStore["Service"]
  readonly modelEndpoints: ModelEndpointStore["Service"]
  readonly models: ModelStore["Service"]
  readonly storagePolicy: StoragePolicyStore["Service"]
  readonly usage: UsageStore["Service"]
  readonly relay: RelayStore["Service"]
  readonly appleApps: AppleAppsStore["Service"]
  readonly signalSwitches: SignalSwitchStore["Service"]
  readonly fileLifecycle: ManagedOutputLifecycleStore["Service"]
}

const persistencePorts = (built: BuiltStores) => {
  const { deps, catalog, intelligence, storagePolicy, writes } = built
  const tools = makeToolStores({
    ...deps,
    dataDir: built.dataDir
  })
  const automations = makeAutomationStores({ ...deps, rules: built.automationRules })
  return Context.mergeAll(
    Context.make(
      Persistence,
      Persistence.of({
        recoverAfterRestart: interruptActiveChatRunsAfterRestart(deps),
        retentionTick: deps.sessionEvents.pruneSupersededSnapshots().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Superseded Session snapshot pruning failed", cause)
          ),
          Effect.andThen(compactExpiredAgentSessions({ ...deps, policy: storagePolicy })),
          Effect.andThen(trimJournals({ ...deps, policy: storagePolicy })),
          Effect.asVoid
        ),
        snapshot: deps.writer.snapshot,
        consistentRead: writes.runInteractive,
        drain: writes.flush
      })
    ),
    Context.make(PersistenceWriteQueue, writes),
    Context.make(ChatEventStore, deps.chatEvents),
    Context.make(SessionLifecycleEvents, deps.sessionEvents),
    Context.make(AutomationCatalog, automations.catalog),
    Context.make(AutomationQueue, automations.queue),
    Context.make(AutomationTriggers, automations.triggers),
    Context.make(WikiEventOutbox, automations.wikiOutbox),
    Context.make(DayActivity, automations.dayActivity),
    Context.make(AutomationHandlerItems, automations.handlerItems),
    Context.make(SpaceStore, makeSpaceStore(deps)),
    Context.make(OwnerPresenceStore, makeOwnerPresenceStore(deps)),
    Context.make(WorkStore, makeWorkStore(deps)),
    Context.make(ConnectionItemStore, makeConnectionItemStore(deps)),
    Context.make(HealthStore, makeHealthStore(deps)),
    Context.make(AppleAppsStore, built.appleApps),
    Context.make(SignalSwitchStore, built.signalSwitches),
    Context.make(CapabilityOfferStore, makeCapabilityOfferStore(deps)),
    Context.make(CommunicationStore, makeCommunicationStore(deps)),
    Context.make(PostStore, makePostStore(deps)),
    Context.make(SessionQueries, makeSessionQueries(deps)),
    Context.make(SessionStore, makeSessionStore(deps)),
    Context.make(TranscriptQueries, makeTranscriptQueries(deps)),
    Context.make(SessionTurnQueries, makeSessionTurnQueries(deps)),
    Context.make(SessionReadState, makeSessionReadState(deps)),
    Context.make(RunQueries, makeRunQueries(deps)),
    Context.make(
      ChatWriteStore,
      makeChatWriteStore({
        ...deps,
        catalog,
        intelligence,
        limits: built.limits,
        rules: built.chatRules
      })
    ),
    Context.make(ToolExecutionStore, tools.executions),
    Context.make(ToolHistoryQueries, tools.history),
    Context.make(ApprovalPolicyStore, makeApprovalPolicyStore(deps)),
    Context.make(DeferredToolCalls, makeDeferredToolCalls(deps)),
    Context.make(TodoStore, makeTodoStore(deps)),
    Context.make(MailStore, makeMailStore(deps)),
    Context.make(AnswerBlockStore, makeAnswerBlockStore(deps)),
    Context.make(MessageReactionStore, makeMessageReactionStore(deps)),
    Context.make(SummaryStore, makeSummaryStore(deps)),
    Context.make(InboxStore, makeInboxStore(deps)),
    Context.make(ModelStore, built.models),
    Context.make(ModelCatalog, catalog),
    Context.make(ContextCompactionStore, makeContextCompactionStore(deps)),
    Context.make(ContextVmStore, makeContextVmStore(deps)),
    Context.make(ReaderPositions, makeReaderPositions(deps)),
    Context.make(MemoryCaptureStore, makeMemoryCaptureStore(deps)),
    Context.make(WikiReadStore, makeWikiReadStore(deps)),
    Context.make(McpStore, makeMcpStore(deps)),
    Context.make(PermissionStore, makePermissionStore(deps)),
    Context.make(PermissionRules, makePermissionRules(deps)),
    Context.make(StoragePolicyStore, storagePolicy),
    Context.make(StorageSessionStore, makeStorageSessionStore(deps, built.filename)),
    Context.make(IntelligenceSettingsStore, intelligence),
    Context.make(LimitSettingsStore, built.limits),
    Context.make(ModelEndpointStore, built.modelEndpoints),
    Context.make(UsageStore, built.usage),
    Context.make(RelayStore, built.relay),
    Context.make(ScriptStore, makeScriptStore(deps)),
    Context.make(SavedScriptStore, makeSavedScriptStore(deps)),
    Context.make(BrowserProcedureStore, makeBrowserProcedureStore(deps)),
    Context.make(DriveUploadStore, makeDriveUploadStore(deps)),
    Context.make(ScriptResults, makeScriptResults(deps)),
    Context.make(ScriptJournal, makeScriptJournal(deps)),
    Context.make(ScriptDurability, makeScriptDurability(deps)),
    Context.make(ScriptSessionKv, makeScriptSessionKv(deps)),
    Context.make(TerminalNoticeStore, makeTerminalNoticeStore(deps)),
    Context.make(AutomationEventHandlers, makeAutomationEventHandlers(deps)),
    Context.make(TaskDoneDossiers, makeTaskDoneDossiers(deps)),
    Context.make(ManagedOutputLifecycleStore, built.fileLifecycle),
    Context.make(BackfillStore, makeBackfillRuntime(deps))
  )
}

export type SqlitePersistence =
  ReturnType<typeof persistencePorts> extends Context.Context<infer Ports> ? Ports : never

const LEGACY_SEARCH_SIGNATURE_TABLES: ReadonlySet<string> = new Set([
  "wiki_embedding_indexes",
  "wiki_embedding_pages",
  "wiki_embedding_chunks",
  "transcript_cursor",
  "transcript_rebuild",
  "wiki_search_chunks",
  "wiki_chunks",
  "wiki_fts"
])

const KNOWN_LEGACY_SEARCH_TABLES: ReadonlySet<string> = new Set([
  ...LEGACY_SEARCH_SIGNATURE_TABLES,
  "search_meta",
  "wiki_fts_data",
  "wiki_fts_idx",
  "wiki_fts_content",
  "wiki_fts_docsize",
  "wiki_fts_config",
  "session_messages_fts",
  "session_messages_fts_data",
  "session_messages_fts_idx",
  "session_messages_fts_content",
  "session_messages_fts_docsize",
  "session_messages_fts_config",
  "embedding_models",
  "search_migrations",
  "effect_sql_migrations",
  "_migrations"
])

const isRetiredLegacySearchDb = (candidatePath: string): boolean => {
  try {
    const db = new DatabaseSync(candidatePath, { readOnly: true })
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      const names = rows
        .flatMap((row) => (typeof row.name === "string" ? [row.name] : []))
        .filter((name) => !name.startsWith("sqlite_"))
      if (names.length === 0) return false
      const hasSignature = names.some((name) => LEGACY_SEARCH_SIGNATURE_TABLES.has(name))
      return hasSignature && names.every((name) => KNOWN_LEGACY_SEARCH_TABLES.has(name))
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

const sameFileIdentity = async (left: string, right: string): Promise<boolean> => {
  if (resolve(left) === resolve(right)) return true
  const [a, b] = await Promise.all([
    stat(left).catch(() => undefined),
    stat(right).catch(() => undefined)
  ])
  return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino
}

const overlapsActiveDatabase = async (
  candidates: ReadonlyArray<string>,
  primaryFilename: string
): Promise<boolean> => {
  const activeFiles = ["", "-wal", "-shm"].map((suffix) => `${primaryFilename}${suffix}`)
  for (const candidate of candidates) {
    for (const active of activeFiles) {
      if (await sameFileIdentity(candidate, active)) return true
    }
  }
  return false
}

export const sqliteStoresOnWriter = (
  options: SqlitePersistenceOptions
): Layer.Layer<
  SqlitePersistence,
  StorageStartupError,
  PersistenceWriteQueue | AutomationRules | ChatRules | SqlClient.SqlClient
> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const writes = yield* PersistenceWriteQueue
      const automationRules = yield* AutomationRules
      const chatRules = yield* ChatRules
      const diagnostics = yield* Diagnostics
      yield* initializeSchema(sql)
      if (options.filename !== SQLITE_MEMORY_FILENAME) {
        const searchFile = join(dirname(options.filename), SQLITE_SEARCH_FILENAME)
        const targets = ["", "-wal", "-shm"].map((suffix) => `${searchFile}${suffix}`)
        const shouldRemove = yield* Effect.promise(async () => {
          if (await overlapsActiveDatabase(targets, options.filename)) return false
          return isRetiredLegacySearchDb(searchFile)
        })
        if (shouldRemove) {
          yield* Effect.forEach(
            targets,
            (file) =>
              Effect.tryPromise({
                try: () => unlink(file),
                catch: (cause) => cause
              }).pipe(
                Effect.catch((cause) => {
                  if (
                    typeof cause === "object" &&
                    cause !== null &&
                    "code" in cause &&
                    cause.code === "ENOENT"
                  )
                    return Effect.void
                  return Effect.logWarning("Could not remove retired search database file", {
                    file,
                    cause
                  })
                })
              ),
            { discard: true }
          )
        }
      }
      const record = options.record
      if (record !== undefined) yield* recordDataVersion(record.storage, record.version)
      yield* installCapture(sql).pipe(
        Effect.mapError((cause) => initError("Could not set up change capture", cause))
      )
      yield* diagnostics.startupPhase("schema_ready")
      const reader =
        options.filename === SQLITE_MEMORY_FILENAME
          ? sql
          : yield* makeSqliteThreadClient({
              filename: options.filename,
              readonly: true,
              connections: READER_CONNECTIONS
            }).pipe(Effect.provide(Reactivity.layer))
      let tellAtCommit: Effect.Effect<void, never, UnitOfWork> | undefined
      let toolResults: ToolResultObjectStore | undefined
      const writer = makeWriter({
        sql,
        reader,
        queue: writes,
        beforeCommit: () => tellAtCommit,
        toolResults: () => toolResults,
        artifactNames:
          options.conversations === undefined ? undefined : makeArtifactNames(options.conversations)
      })
      const fileLifecycle = makeManagedOutputLifecycleStore({ writer, reader })
      const managedOutputs = options.managedOutputs
      toolResults =
        managedOutputs === undefined
          ? undefined
          : makeToolResultObjects(managedOutputs, fileLifecycle)
      const intelligence = yield* makeIntelligenceSettingsStore({ writer }).pipe(
        Effect.mapError((cause) =>
          initError("Could not construct intelligence settings storage", cause)
        )
      )
      const modelEndpoints = yield* makeModelEndpointStore({ writer }).pipe(
        Effect.mapError((cause) => initError("Could not construct model endpoint storage", cause))
      )
      const catalog = yield* makeModelCatalog({
        host: options.models,
        refresh: options.refreshModelHost,
        install: makeModelDefaultsSeed({ writer })
      }).pipe(
        Effect.mapError((cause) => initError("Could not construct model settings storage", cause))
      )
      const models = makeModelStore({ writer, catalog })
      const journalRuntime = yield* makeJournalRuntime(sql, {
        initialize: false,
        subscriberCapacity: 4_096,
        reader
      }).pipe(Effect.mapError((cause) => initError("Could not construct journal runtime", cause)))
      const storagePolicy = yield* makeStoragePolicyStore({ writer }).pipe(
        Effect.mapError((cause) => initError("Could not construct Storage policy", cause))
      )
      const chatEvents = makeChatEventStore({ writer, journal: journalRuntime })
      const sessionEvents = makeSessionLifecycleEvents({
        writer,
        journal: journalRuntime,
        chatEvents
      })
      tellAtCommit = makeTellAtCommit({ sql, sessionEvents, chatEvents })
      const deps: PersistenceDeps = { writer, reader, chatEvents, sessionEvents, diagnostics }
      const limits = yield* makeLimitSettingsStore(deps).pipe(
        Effect.mapError((cause) => initError("Could not construct limit settings storage", cause))
      )
      const usage = yield* makeUsageStore(deps).pipe(
        Effect.mapError((cause) => initError("Could not construct usage storage", cause))
      )
      const relay = yield* makeRelayStore(deps).pipe(
        Effect.mapError((cause) => initError("Could not construct relay storage", cause))
      )
      const appleApps = yield* makeAppleAppsStore({ writer }).pipe(
        Effect.mapError((cause) =>
          initError("Could not construct Apple apps settings storage", cause)
        )
      )
      const signalSwitches = yield* makeSignalSwitchStore(deps)
      const ports = persistencePorts({
        filename: options.filename,
        dataDir: options.dataDir,
        deps,
        writes,
        automationRules,
        chatRules,
        catalog,
        intelligence,
        limits,
        modelEndpoints,
        models,
        storagePolicy,
        usage,
        relay,
        appleApps,
        signalSwitches,
        fileLifecycle
      })
      yield* Effect.addFinalizer(() => Effect.promise(fileLifecycle.drain))
      yield* diagnostics.startupPhase("persistence_ready")
      return ports
    })
  )

export const sqliteStoresLayer = (
  options: SqlitePersistenceOptions
): Layer.Layer<
  SqlitePersistence,
  StorageStartupError,
  PersistenceWriteQueue | AutomationRules | ChatRules
> =>
  sqliteStoresOnWriter(options).pipe(
    Layer.provide(
      Layer.unwrap(
        migrateAtStartup(options.filename).pipe(
          Effect.as(sqliteWriterLayer({ filename: options.filename }))
        )
      )
    )
  )
