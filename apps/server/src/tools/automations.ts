import { countOf } from "@arden-hq/std/count"
import { clipLine } from "@arden-hq/std/text"
import { randomUUID } from "node:crypto"
import {
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_HISTORY,
  TRIGGER_TYPE,
  automationPermissionChat,
  type Automation,
  type AutomationChange,
  type AutomationChatChoice,
  type AutomationCooldown,
  type AutomationModel,
  type AutomationTriggerInput,
  type CreateAutomationInput,
  type UpdateAutomationInput
} from "@arden-hq/protocol/automations"
import {
  AutomationModelSchema,
  AutomationSchema,
  SystemAutomationChatSchema
} from "@arden-hq/protocol/effect/automations"
import { MCP_CONNECTION_STATUS, type McpServer } from "@arden-hq/protocol/mcp"
import { DEFAULT_APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import {
  LIMIT_SETTINGS_CHANGE,
  PLAN_STOP,
  TOKEN_CAP,
  effectiveBackgroundLimit,
  type AutomationLimit
} from "@arden-hq/protocol/settings"
import { Effect, Option, Schema } from "effect"
import type { AutomationRuntime } from "../automations/runtime.js"
import type { CallEffects } from "../execution/tool-effect.js"
import { SafeMcpJsonSchemaValidator } from "../mcp/schema-validator.js"
import { McpConnections } from "../mcp/service.js"
import { capTokens, stopPercent } from "../models/plan-limits.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { AutomationId } from "../persistence/automations/model.js"
import { AutomationQueue } from "../persistence/automations/queue.js"
import type { AutomationStoreError } from "../persistence/automations/store.js"
import { AUTOMATION_WRITE_TOOL } from "../persistence/automations/tool-names.js"
import { ModelStore } from "../persistence/models/store.js"
import {
  ApprovalPolicyStore,
  sessionApprovalMode
} from "../persistence/permissions/approval-policy.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SessionStore } from "../persistence/sessions/store.js"
import { LimitSettingsStore } from "../persistence/settings/store.js"
import { SignalsService } from "../signals/control.js"
import {
  CREATE_APPROVAL_EDITS,
  createCardOf,
  createChatWhere,
  createConflict,
  promptWriterOf,
  updateCard
} from "./automation-create-card.js"
import {
  automationResource,
  deletedAutomationResource,
  lastAutomationVersion,
  resolveAutomation,
  resolveChatRef,
  storeFailure
} from "./automation-records.js"
import { automationData, historyOf, isRunning, nextRunAt } from "./automation-tool-data.js"
import {
  CREATE_CHAT,
  CreateParametersSchema,
  RefParametersSchema,
  RunsParametersSchema,
  UpdateParametersSchema
} from "./automation-tool-schema.js"
import {
  SYSTEM_ACCEPTS,
  automationRunLines,
  chatLabel,
  connectionEventTriggerNotes,
  connectionEventsSummaryLines,
  droppedTriggerLines,
  formatAutomation,
  historyLabel,
  modelLabel,
  scheduleStatus,
  systemLines,
  triggersLabel,
  type AutomationModelInfo
} from "./automation-tool-text.js"
import type { ToolTrigger } from "./automation-tool-schema.js"
import { CONVERSION, toolTriggerInputs, toolTriggerSpecs } from "./automation-tool-triggers.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool, type ServerToolMetadataInput } from "./define.js"
import { AutomationEventHandlers } from "../persistence/automations/event-handlers.js"
import { checkEventHandler } from "../automations/event-handler.js"
import { currentMillis } from "../runtime/clock.js"
import { requireResult, toolFailure, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  EMPTY_PARAMS,
  readToolMeta,
  runEffect,
  runTool,
  writeToolMeta
} from "./tool-kit.js"

interface AutomationToolServices {
  readonly store: AutomationCatalog["Service"]
  readonly runNow: AutomationRuntime["Service"]["runNow"]
  readonly sessions: SessionQueries["Service"]
  readonly sessionStore: SessionStore["Service"]
  readonly models: ModelStore["Service"]
  readonly policy: ApprovalPolicyStore["Service"]
  readonly limits: LimitSettingsStore["Service"]
  readonly apps: McpConnections["Service"]["snapshot"]
  readonly signals: SignalsService["Service"] | undefined
  readonly handlers: AutomationEventHandlers["Service"] | undefined
}

const automationGuards = AutomationSchema.guards
const chatGuards = SystemAutomationChatSchema.guards

const runStore = <A>(effect: Effect.Effect<A, AutomationStoreError>, signal: AbortSignal) =>
  runTool(effect, signal, storeFailure)
const applyStore = <A>(
  effects: CallEffects,
  effect: Effect.Effect<A, AutomationStoreError>,
  signal: AbortSignal
) => applyTool(effects, effect, signal, storeFailure)

const autoRead = (
  meta: Pick<ServerToolMetadataInput, "display_name" | "approval_preview">
): ServerToolMetadataInput =>
  readToolMeta({ ...meta, source: "_automations", permissions: ["automation"] })

const autoWrite = (
  meta: Partial<ServerToolMetadataInput> &
    Pick<ServerToolMetadataInput, "display_name" | "approval_preview" | "destructive">
): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "arden_db",
    source: "_automations",
    concurrency_group: "automations",
    default_approval: "ask",
    permissions: ["automation"],
    ...meta
  })

const availableWords = (servers: ReadonlyArray<McpServer>): string => {
  const events = servers
    .filter((s) => s.status === MCP_CONNECTION_STATUS.connected)
    .flatMap((s) =>
      s.events.map((event) => {
        const properties = event.inputSchema["properties"]
        const names =
          typeof properties === "object" && properties !== null ? Object.keys(properties) : []
        const description = clipLine(event.description, 160)
        return `${s.name}/${event.name}${names.length === 0 ? "" : ` (arguments: ${names.join(", ")})`}${description === "" ? "" : ` – ${description}`}`
      })
    )
  if (events.length === 0) return "No connected app lists events right now."
  const shown = events.slice(0, 40)
  return `Events connected apps list: ${shown.join("; ")}${events.length > shown.length ? `; and ${events.length - shown.length} more` : ""}.`
}

const assertAppEvents = async (
  triggers: ReadonlyArray<ToolTrigger> | undefined,
  apps: () => Effect.Effect<ReadonlyArray<McpServer>>,
  creating: boolean
): Promise<void> => {
  const mcpTriggers = triggers?.filter(
    (t) => t.type === TRIGGER_TYPE.event && t.event_type === AUTOMATION_EVENT_TYPE.mcp_event
  )
  if (!mcpTriggers?.length) return
  const servers = await runEffect(apps())
  const validator = new SafeMcpJsonSchemaValidator()
  const fail = (message: string) => toolRefusal(message, "App event unavailable")
  for (const trigger of mcpTriggers) {
    if (trigger.type !== TRIGGER_TYPE.event) continue
    const selector = trigger.mcp_event
    if (selector == null) {
      if (!creating && selector === undefined) continue
      throw fail(`An mcp.event trigger needs mcp_event. ${availableWords(servers)}`)
    }
    const server = servers.find((c) => c.name === selector.server)
    if (server === undefined)
      throw fail(
        `No MCP app is named ${JSON.stringify(selector.server)}. ${availableWords(servers)}`
      )
    if (server.status !== MCP_CONNECTION_STATUS.connected)
      throw fail(
        `The MCP app ${JSON.stringify(server.name)} is not connected, so its events are unknown. The user connects it in Settings first.`
      )
    const event = server.events.find((c) => c.name === selector.event)
    if (event === undefined)
      throw fail(
        `${JSON.stringify(server.name)} lists no event ${JSON.stringify(selector.event)}. ${availableWords(servers)}`
      )
    const checked = validator.getValidator(event.inputSchema)(selector.arguments ?? {})
    if (!checked.valid)
      throw fail(
        `The arguments for ${server.name}/${event.name} do not match its input schema: ${checked.errorMessage ?? "invalid"}. Schema: ${JSON.stringify(event.inputSchema).slice(0, 2_000)}`
      )
  }
}

const modelOf = (model: string | null | undefined): AutomationModel =>
  model == null ? { kind: "inherited" } : { kind: "chosen", model_id: model }
const cooldownOf = (minutes: number | null | undefined): AutomationCooldown =>
  minutes == null ? { kind: "none" } : { kind: "minutes", minutes }

const updateTriggersOf = (
  triggers: ReadonlyArray<ToolTrigger>
): ReadonlyArray<AutomationTriggerInput> => {
  const inputs = toolTriggerInputs(triggers)
  if (inputs.kind === CONVERSION.refused)
    throw toolFailure({ reason: "invalid", message: inputs.message }, "Invalid Automation request")
  return inputs.triggers
}

const createRequestOf = (
  input: Omit<typeof CreateParametersSchema.Type, "chat" | "chat_ref" | "reads" | "will_not">,
  chat: AutomationChatChoice
): CreateAutomationInput => {
  const specs = toolTriggerSpecs(input.triggers)
  if (specs.kind === CONVERSION.refused) throw toolRefusal(specs.message, "Settings refused")
  return {
    chat,
    name: input.name,
    prompt: input.prompt,
    description:
      input.description === undefined
        ? { kind: "none" }
        : { kind: "manual", text: input.description },
    model: modelOf(input.model),
    history: input.history,
    triggers: specs.triggers,
    enabled: input.enabled ?? true,
    approval_mode: input.approval_mode ?? DEFAULT_APPROVAL_MODE,
    cooldown: cooldownOf(input.cooldown_minutes)
  }
}

const updateRequestOf = (
  input: Omit<
    (typeof UpdateParametersSchema.Type)["changes"],
    | "chat"
    | "chat_ref"
    | "action_mode"
    | "pause_at_percent"
    | "max_tokens_per_run"
    | "reset_to_default"
  >,
  chat: AutomationChatChoice | undefined
): UpdateAutomationInput => {
  const changes: Array<AutomationChange> = []
  if (chat !== undefined) changes.push({ kind: "chat", chat })
  if (input.name !== undefined) changes.push({ kind: "name", name: input.name })
  if (input.prompt !== undefined) changes.push({ kind: "prompt", prompt: input.prompt })
  if (input.description !== undefined)
    changes.push({ kind: "description", description: input.description })
  if (input.model !== undefined) changes.push({ kind: "model", model: modelOf(input.model) })
  if (input.history !== undefined) changes.push({ kind: "history", history: input.history })
  if (input.triggers !== undefined)
    changes.push({ kind: "triggers", triggers: updateTriggersOf(input.triggers) })
  if (input.enabled !== undefined) changes.push({ kind: "enabled", enabled: input.enabled })
  if (input.cooldown_minutes !== undefined)
    changes.push({ kind: "cooldown", cooldown: cooldownOf(input.cooldown_minutes) })
  return { changes }
}

const automationModelInfo = async (
  automation: Automation,
  services: AutomationToolServices,
  signal: AbortSignal
): Promise<AutomationModelInfo> => {
  const { chat } = automation
  const runChat = chatGuards.none(chat)
    ? null
    : await runTool(services.sessions.loadHistoryHeader(chat.session_id), signal, (error) =>
        toolFailure(
          {
            reason: error.reason,
            message: `Could not read the Automation's chat: ${error.message}`
          },
          "Chat unavailable"
        )
      )
  const permissionChat = automationPermissionChat(automation)
  const permission =
    permissionChat === null
      ? null
      : await runTool(
          services.policy.session(permissionChat),
          signal,
          "Chat permissions unavailable"
        )
  const context = {
    chat_ref: chatGuards.yours(chat) ? (runChat?.publicRef ?? null) : null,
    action_mode: permission && sessionApprovalMode(permission)
  }
  if (automationGuards.system(automation) && !automation.settings.settable.includes("model"))
    return { ...context, model_source: "source_chat", effective_model: null }
  if (AutomationModelSchema.guards.chosen(automation.model))
    return { ...context, model_source: "override", effective_model: automation.model.model_id }
  if (chatGuards.yours(chat) && historyOf(automation) === AUTOMATION_HISTORY.chat) {
    if (runChat === null) return { ...context, model_source: "unknown", effective_model: null }
    const selection = await runTool(
      services.models.selection(runChat.sessionId),
      signal,
      "Model unavailable"
    )
    return { ...context, model_source: "chat", effective_model: selection.modelId }
  }
  const settings = await runTool(services.models.snapshot(), signal, "Model unavailable")
  return {
    ...context,
    model_source: "background",
    effective_model: settings.roleOverrides.background.modelId
  }
}

const chosenChat = async (
  choice: { readonly where: "current" | "own" | undefined; readonly chat_ref: string | undefined },
  services: AutomationToolServices,
  currentSessionId: string,
  signal: AbortSignal
): Promise<AutomationChatChoice> => {
  if (choice.chat_ref === undefined)
    return choice.where === CREATE_CHAT.own
      ? { kind: "own" }
      : { kind: "yours", session_id: currentSessionId }
  if (choice.where === CREATE_CHAT.own)
    throw toolRefusal("Choose chat=own or a chat_ref, not both", "Conflicting chat")
  return {
    kind: "yours",
    session_id: (await resolveChatRef(services.sessionStore, choice.chat_ref, signal)).sessionId
  }
}

const readSignalsOverview = (
  signals: SignalsService["Service"] | undefined,
  signal: AbortSignal
) =>
  signals === undefined
    ? Promise.resolve(undefined)
    : runEffect(signals.overview().pipe(Effect.orElseSucceed(() => undefined)), signal)

const setEventHandler = async (
  services: AutomationToolServices,
  current: Automation,
  code: string | null,
  call: {
    readonly keys: ReadonlyArray<string>
    readonly effects: CallEffects
    readonly signal: AbortSignal
  }
) => {
  if (call.keys.some((field) => field !== "event_handler"))
    throw toolRefusal(
      "Change the event handler in a separate automation_update call",
      "Separate handler change"
    )
  if (services.handlers === undefined)
    throw toolRefusal("Event handlers are not available here", "Handlers unavailable")
  const problem = code === null ? undefined : await checkEventHandler(code)
  if (problem !== undefined)
    throw toolRefusal(`The event handler does not parse: ${problem}`, "Handler invalid")
  const saved = await applyStore(
    call.effects,
    services.handlers.set({
      automationId: AutomationId.make(current.task_id),
      code,
      now: currentMillis()
    }),
    call.signal
  )
  return {
    result:
      saved === undefined
        ? `Removed the event handler of ${current.name}. Each event wakes it again.`
        : `Saved the event handler of ${current.name} (revision ${saved.revision}). It screens each event before the Automation wakes; a skipped event starts no Automation run.`,
    preview: saved === undefined ? "Handler removed" : `Handler saved (r${saved.revision})`,
    data: {
      automation_ref: current.automation_ref,
      event_handler: saved === undefined ? null : { revision: saved.revision }
    }
  }
}

const makeAutomationTools = (services: AutomationToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: AUTOMATION_WRITE_TOOL.create,
    summary: "Sets up a new automation.",
    discovery: { group: "automations" },
    description:
      "Load the automation-design Skill before creating an Automation. Create one Automation with time, event, idle, or chat-turn count triggers; several event triggers are allowed. Chain Automations only when the user asks: the later one gets an automation.run_ended trigger. A chain is one step deep (a run it started never starts another), and an Automation never wakes itself. Use it for future time, event, or cadence; do useful immediate work now and do not combine it with a Task in the chat or a Workflow merely for liveness. It lives and reports in one chat: chat=own (default) gives independent recurring work such as recurring reminders, briefs, digests and monitors a chat of its own; chat=current when the user asks for results in this chat, or for a reminder or check back on a request made in this conversation; chat_ref for another of the user's chats or a Space room. Tell the user where its reports will go. Choose history explicitly: fresh starts each run with no history; chat reads the chat's history. An Automation that reads one of the user's chats runs on that chat's model. In one of the user's chats, a run that reads it works in a hidden copy with that chat's model and action mode, and one that starts fresh works in the Automation's own chat with its own; only the report reaches the user's chat. Each run's final reply is its report. Write the alert rule into the prompt: \"tell me when X\" also reports a new obstacle to X that needs the user, \"only tell me when X\" reports nothing else, not even errors, and each run declares its verdict with report (news, or no_change when nothing qualifies). A watch for one result is temporary even without a deadline: write its end (a date or a number of checks) into the prompt and tell the run to stop with automation_followup once X is confirmed or the end passes; never extend it on your own. A stopped Automation, or a one-time one that ran, is removed on its own; do not clean it up. For retained Memory reports, create with enabled=false, choose or reuse a source directory, bind it with wiki_create_directory (with automation_ref), then enable with automation_update. Save wiki_publish_report instructions in the prompt.",
    parameters: Schema.toStandardSchemaV1(CreateParametersSchema, {
      parseOptions: { onExcessProperty: "error" }
    }),
    metadata: autoWrite({
      display: [
        { fact: "card", value: "automation" },
        { fact: "result", value: "automation_created" },
        { fact: "refresh", value: "automations" }
      ],
      display_name: "Create Automation",
      standing: "always",
      approval_preview: "Create this Automation.",
      destructive: false,
      requirement: "boundary",
      idempotent: false
    }),
    approvalPrompt: createCardOf({ models: services.models }),
    approvalEdits: CREATE_APPROVAL_EDITS,
    execute: async (input, ctx, effects) => {
      const problem = createConflict(input)
      if (problem !== undefined) throw toolRefusal(problem, "Settings refused")
      await assertAppEvents(input.triggers, services.apps, true)
      const { chat: requested, chat_ref, reads: _r, will_not: _w, ...automationInput } = input
      const chat = await chosenChat(
        { where: createChatWhere(requested, chat_ref), chat_ref },
        services,
        ctx.run.sessionId,
        ctx.signal
      )
      const automation = await applyStore(
        effects,
        services.store.create(
          {
            ...createRequestOf(automationInput, chat),
            idempotency_key: randomUUID(),
            idempotency_scope: "global"
          },
          promptWriterOf(ctx.approval),
          { runId: ctx.run.runId, toolCallId: ctx.toolCallId }
        ),
        ctx.signal
      )
      const [modelInfo, signalsOverview] = await Promise.all([
        automationModelInfo(automation, services, ctx.signal),
        readSignalsOverview(services.signals, ctx.signal)
      ])
      const eventNotes =
        signalsOverview === undefined
          ? []
          : connectionEventTriggerNotes(automation.triggers, signalsOverview)
      return {
        result: [
          `Created Automation: ${automation.name}`,
          `Reference: ${automation.automation_ref}`,
          "Triggers:",
          triggersLabel(automation, "  "),
          `Schedule: ${scheduleStatus(automation)}`,
          `Reports go to: ${chatLabel(automation, modelInfo, ctx.run.sessionId)}`,
          `History: ${historyLabel(automation)}`,
          `Model: ${modelLabel(modelInfo)}`,
          `Next run: ${nextRunAt(automation) ?? "not scheduled"}`,
          ...eventNotes,
          "It is saved; do not create it again."
        ].join("\n"),
        preview: `Created (${automation.automation_ref})`,
        data: automationData(automation, modelInfo)
      }
    }
  }),
  defineServerTool({
    name: "automation_list",
    summary: "Looks at your automations.",
    discovery: { group: "automations" },
    description:
      "List every user and built-in system Automation by stable ref, with no limit, plus available connection events and whether their switches are enabled or turned off. Each Automation entry has its full instructions, schedule, chat, history, effective model, action mode and current status. A system Automation also shows the settings it accepts and those changed from their default.",
    parameters: EMPTY_PARAMS,
    metadata: autoRead({ display_name: "List Automations", approval_preview: "List Automations." }),
    execute: async (_input, ctx) => {
      const [listed, signalsOverview] = await Promise.all([
        runStore(services.store.list(), ctx.signal),
        readSignalsOverview(services.signals, ctx.signal)
      ])
      const automations = [...listed].sort((a, b) =>
        a.automation_ref.localeCompare(b.automation_ref)
      )
      const entries = await Promise.all(
        automations.map(async (automation) => ({
          automation,
          modelInfo: await automationModelInfo(automation, services, ctx.signal)
        }))
      )
      const automationsText =
        entries.length === 0
          ? "No Automations."
          : entries
              .map(({ automation, modelInfo }) =>
                formatAutomation(automation, modelInfo, ctx.run.sessionId)
              )
              .join("\n\n")
      const eventsText =
        signalsOverview === undefined
          ? undefined
          : connectionEventsSummaryLines(signalsOverview).join("\n")
      return {
        result: eventsText === undefined ? automationsText : `${automationsText}\n\n${eventsText}`,
        preview: `${countOf(entries.length, "Automation")}`,
        data: {
          automations: entries.map(({ automation, modelInfo }) =>
            automationData(automation, modelInfo)
          ),
          ...(signalsOverview === undefined
            ? {}
            : {
                connection_events: signalsOverview.events.map((event) => ({
                  event_type: event.event_type,
                  label: event.label,
                  available: event.available,
                  enabled: event.enabled
                }))
              })
        }
      }
    }
  }),
  defineServerTool({
    name: "automation_list_runs",
    summary: "Looks at an automation’s past runs.",
    discovery: { group: "automations" },
    description:
      "List recent runs for one Automation by exact automation_ref. A run skipped by its run_only_if sentence appears with its event; that is expected, not a failure.",
    parameters: Schema.toStandardSchemaV1(RunsParametersSchema),
    metadata: autoRead({
      display_name: "List Automation Runs",
      approval_preview: "List recent Automation runs."
    }),
    execute: async (input, ctx) => {
      const automation = await resolveAutomation(services.store, input.automation_ref, ctx.signal)
      const runs = requireResult(
        "run listing",
        await runStore(
          services.store.runs(AutomationId.make(automation.task_id), input.limit),
          ctx.signal
        )
      )
      return {
        result:
          runs.length === 0
            ? `No runs for ${input.automation_ref}.`
            : runs.map(automationRunLines).join("\n"),
        preview: `${countOf(runs.length, "Automation run")}`,
        data: { automation_ref: input.automation_ref, runs }
      }
    }
  }),
  defineServerTool({
    name: AUTOMATION_WRITE_TOOL.update,
    summary: "Changes an automation’s instructions or schedule.",
    discovery: { group: "automations" },
    description: `Load the automation-design Skill before revising an Automation's instructions or schedule. Update one Automation by exact automation_ref. Use chat=current, chat=own or chat_ref to move future runs to another chat; history chooses whether each run starts fresh or reads that chat. Runs act with the action mode of their chat, or of their own chat when they start fresh in one of the user's. Five changes each go in a call of their own: action_mode, the plan limits (pause_at_percent and max_tokens_per_run together), reset_to_default, event_handler, and a model change when the runs read one of the user's chats. Other changes edit instructions, model, triggers or schedule. Sending triggers replaces the list: send each trigger to keep with its id (t1, t2) from the Automation's text; a field you leave out keeps its stored value, such as an old field condition, and null clears it. ${SYSTEM_ACCEPTS} Use reset_to_default to undo one of its changed settings. To add an installed tool to a built-in Automation: look the tool up if unsure what it is, check its command exists, offer that command with permission_offer (permission.command) (its card has Arden's own jobs; a built-in runs only commands that list allows), then change its prompt here to use it, and tell the person reset_to_default prompt restores the shipped one.`,
    parameters: Schema.toStandardSchemaV1(UpdateParametersSchema, {
      parseOptions: { onExcessProperty: "error" }
    }),
    metadata: autoWrite({
      display: [{ fact: "refresh", value: "automations" }],
      display_name: "Update Automation",
      standing: "always",
      approval_preview: "Update this Automation.",
      destructive: true,
      idempotent: false
    }),
    approvalPrompt: async (input, ctx) => {
      const current = await resolveAutomation(services.store, input.automation_ref, ctx.signal)
      return {
        preview: `Update ${current.name}.`,
        presentation: updateCard(current, input.changes)
      }
    },
    execute: async (input, ctx, effects) => {
      const current = await resolveAutomation(services.store, input.automation_ref, ctx.signal)
      const {
        chat: where,
        chat_ref,
        action_mode,
        pause_at_percent,
        max_tokens_per_run,
        reset_to_default,
        event_handler,
        ...changes
      } = input.changes
      await assertAppEvents(changes.triggers, services.apps, false)
      const keys = Object.keys(input.changes)
      const requireAlone = (fields: ReadonlyArray<string>, message: string, preview: string) => {
        if (!keys.every((field) => fields.includes(field))) throw toolRefusal(message, preview)
      }
      if (automationGuards.system(current)) {
        const accepted: ReadonlyArray<string> = [
          ...current.settings.settable,
          "pause_at_percent",
          "max_tokens_per_run",
          "reset_to_default"
        ]
        const locked = keys.filter((field) => !accepted.includes(field))
        if (locked.length > 0)
          throw toolRefusal(
            `${current.name} is a system Automation and cannot change ${locked.join(", ")}. It accepts only ${accepted.join(", ")}.`,
            "Fixed by the system"
          )
      }
      if (reset_to_default !== undefined) {
        requireAlone(
          ["reset_to_default"],
          "Reset a setting in a separate automation_update call",
          "Separate reset"
        )
        if (automationGuards.user(current))
          throw toolRefusal("Only a system Automation has defaults to reset", "No default")
        const reset = requireResult(
          "reset",
          await applyStore(
            effects,
            services.store.resetSystemSetting(AutomationId.make(current.task_id), reset_to_default),
            ctx.signal
          )
        )
        const modelInfo = await automationModelInfo(reset, services, ctx.signal)
        return {
          result: [
            `Reset ${reset_to_default} of ${reset.name} to its default`,
            "Triggers:",
            triggersLabel(reset, "  "),
            `Schedule: ${scheduleStatus(reset)}`,
            `Model: ${modelLabel(modelInfo)}`,
            ...systemLines(reset)
          ].join("\n"),
          preview: `Reset (${reset.automation_ref})`,
          data: automationData(reset, modelInfo)
        }
      }
      if (event_handler !== undefined)
        return setEventHandler(services, current, event_handler, {
          keys,
          effects,
          signal: ctx.signal
        })
      if (pause_at_percent !== undefined || max_tokens_per_run !== undefined) {
        requireAlone(
          ["pause_at_percent", "max_tokens_per_run"],
          "Change this Automation's plan limits in a separate automation_update call",
          "Separate limit change"
        )
        return setAutomationLimits(services.limits, current, current.automation_ref, {
          pause_at_percent,
          max_tokens_per_run,
          signal: ctx.signal
        })
      }
      if (action_mode !== undefined) {
        requireAlone(
          ["action_mode"],
          "Change the chat's permissions in a separate automation_update call",
          "Separate permission change"
        )
        const permissionChat = automationPermissionChat(current)
        if (permissionChat === null) throw toolRefusal("This Automation has no chat", "No chat")
        await applyTool(
          effects,
          services.policy.setSession({ sessionId: permissionChat, mode: action_mode }),
          ctx.signal,
          "Chat permissions unavailable"
        )
      }
      const chat =
        where === undefined && chat_ref === undefined
          ? undefined
          : await chosenChat({ where, chat_ref }, services, ctx.run.sessionId, ctx.signal)
      const chatModelChange =
        chatGuards.yours(current.chat) &&
        chat === undefined &&
        (changes.history ?? historyOf(current)) === AUTOMATION_HISTORY.chat &&
        changes.model != null
      if (chatModelChange && chatGuards.yours(current.chat) && changes.model != null) {
        requireAlone(
          ["model"],
          "Change the chat's model in a separate automation_update call",
          "Separate model change"
        )
        await applyTool(
          effects,
          services.models.setSessionModel(current.chat.session_id, changes.model),
          ctx.signal,
          "Model unavailable"
        )
      }
      const updated =
        chatModelChange || action_mode !== undefined
          ? current
          : requireResult(
              "update",
              await applyStore(
                effects,
                services.store.update(
                  AutomationId.make(current.task_id),
                  updateRequestOf(changes, chat),
                  promptWriterOf(ctx.approval),
                  { runId: ctx.run.runId, toolCallId: ctx.toolCallId }
                ),
                ctx.signal
              )
            )
      const [modelInfo, signalsOverview] = await Promise.all([
        automationModelInfo(updated, services, ctx.signal),
        readSignalsOverview(services.signals, ctx.signal)
      ])
      const dropped =
        changes.triggers === undefined || updated === current
          ? []
          : droppedTriggerLines(current, updateTriggersOf(changes.triggers), "  ")
      const eventNotes =
        signalsOverview === undefined
          ? []
          : connectionEventTriggerNotes(updated.triggers, signalsOverview)
      return {
        result: [
          `Updated Automation: ${updated.name}`,
          `Reference: ${updated.automation_ref}`,
          "Triggers:",
          triggersLabel(updated, "  "),
          ...(dropped.length === 0
            ? []
            : ["Dropped by this write (no trigger checks them now):", ...dropped]),
          `Schedule: ${scheduleStatus(updated)}`,
          ...(!updated.enabled && isRunning(updated) ? ["Current run: still running"] : []),
          ...(automationGuards.user(updated)
            ? [
                `Chat: ${chatLabel(updated, modelInfo, ctx.run.sessionId)}`,
                `History: ${historyLabel(updated)}`
              ]
            : []),
          `Model: ${modelLabel(modelInfo)}`,
          ...systemLines(updated),
          ...eventNotes
        ].join("\n"),
        preview: `Updated (${updated.automation_ref})`,
        data: automationData(updated, modelInfo)
      }
    }
  }),
  defineServerTool({
    name: "automation_delete",
    summary: "Removes an automation.",
    discovery: { group: "automations" },
    description:
      "End one Automation by exact automation_ref when its job is finished or the user no longer wants it: it is removed and its own chat, with its reports, is archived. To stop it only for now, pause it with automation_update enabled=false instead. Built-in system Automations cannot be deleted; pause them. Asks by default.",
    parameters: Schema.toStandardSchemaV1(RefParametersSchema),
    metadata: autoWrite({
      display: [{ fact: "refresh", value: "automations" }],
      display_name: "Delete Automation",
      standing: "always",
      approval_preview: "Delete this Automation and archive its chat.",
      destructive: true,
      idempotent: true
    }),
    execute: async (input, ctx, effects) => {
      const automation = await resolveAutomation(services.store, input.automation_ref, ctx.signal)
      const lastVersion = await lastAutomationVersion(services.store, automation, ctx.signal)
      requireResult(
        "delete",
        await applyStore(
          effects,
          services.store.delete(AutomationId.make(automation.task_id)),
          ctx.signal
        )
      )
      return {
        result: `Deleted Automation: ${automation.name} (${input.automation_ref})`,
        preview: "Deleted",
        data: { automation_ref: input.automation_ref, name: automation.name },
        host: appliedReceipt(
          ctx,
          deletedAutomationResource(
            { ...automation, automation_ref: input.automation_ref },
            lastVersion
          )
        )
      }
    }
  }),
  defineServerTool({
    name: "automation_run",
    summary: "Starts an automation right now.",
    discovery: { group: "automations" },
    description:
      "Queue one run of an Automation now. An enabled Automation starts as soon as a worker is free. A paused one is queued but waits until it is resumed; this does not resume it or its schedule. Refused while it is already running. Returns before the run ends; check automation_list_runs for the outcome. A system Automation that needs its trigger's input (Chat summaries) has no manual run. Uses the user's approval settings.",
    parameters: Schema.toStandardSchemaV1(RefParametersSchema),
    metadata: autoWrite({
      display: [{ fact: "refresh", value: "automations" }],
      detached: true,
      display_name: "Run Automation",
      action: "execute",
      approval_preview: "Run this Automation now.",
      destructive: true,
      policy_scope: "internal",
      open_world: true,
      idempotent: false
    }),
    execute: async (input, ctx, effects) => {
      const automation = await resolveAutomation(services.store, input.automation_ref, ctx.signal)
      if (automationGuards.system(automation) && !automation.manual_run)
        throw toolRefusal(
          `${automation.name} runs only when its trigger fires; it has no manual run`,
          "No manual run"
        )
      if (isRunning(automation))
        throw toolRefusal("The Automation is already running", "Already running")
      const started = await runStore(
        services.runNow(AutomationId.make(automation.task_id)),
        ctx.signal
      )
      if (!started)
        throw toolRefusal(
          "The Automation disappeared before it could be queued",
          "Automation not found"
        )
      effects.applied()
      return {
        result: automation.enabled
          ? `Automation ${input.automation_ref} queued. Use automation_list_runs to inspect its outcome.`
          : `Automation ${input.automation_ref} is paused: the run waits and starts when it is resumed.`,
        preview: "Queued",
        data: { automation_ref: input.automation_ref, status: "queued" },
        host: appliedReceipt(
          ctx,
          automationResource(
            { ...automation, automation_ref: input.automation_ref },
            `${automation.name}: run queued`
          )
        )
      }
    }
  })
]

const UNLIMITED_LIMIT: AutomationLimit = {
  pause: { kind: PLAN_STOP.unlimited },
  cap: { kind: TOKEN_CAP.uncapped }
}

const pauseSummary = (background: number | null, ownPause: number | undefined): string => {
  if (background === null)
    return ownPause === undefined
      ? "No plan stop; available credits may be used"
      : `Pauses at ${ownPause}% of the plan`
  if (ownPause === undefined) return `Pauses with the background limit at ${background}%`
  if (ownPause < background) return `Pauses at ${ownPause}% of the plan`
  return `Pauses at ${background}%: its own ${ownPause}% is above the background limit`
}

const setAutomationLimits = async (
  limits: LimitSettingsStore["Service"],
  automation: Automation,
  automationRef: string,
  input: {
    readonly pause_at_percent: number | null | undefined
    readonly max_tokens_per_run: number | null | undefined
    readonly signal: AbortSignal
  }
) => {
  const before = await runTool(limits.settings(), input.signal, "Limits not saved")
  const prev = before.automationLimits[automation.task_id] ?? UNLIMITED_LIMIT
  let nextPause = prev.pause
  if (input.pause_at_percent === null) nextPause = { kind: PLAN_STOP.unlimited }
  else if (input.pause_at_percent !== undefined)
    nextPause = { kind: PLAN_STOP.at, percent: input.pause_at_percent }
  let nextCap = prev.cap
  if (input.max_tokens_per_run === null) nextCap = { kind: TOKEN_CAP.uncapped }
  else if (input.max_tokens_per_run !== undefined)
    nextCap = { kind: TOKEN_CAP.capped, tokens: input.max_tokens_per_run }
  const settings = await runTool(
    limits.updateSettings([
      {
        kind: LIMIT_SETTINGS_CHANGE.automationLimit,
        automation: automation.task_id,
        value: { pause: nextPause, cap: nextCap }
      }
    ]),
    input.signal,
    "Limits not saved"
  )
  const own = settings.automationLimits[automation.task_id] ?? UNLIMITED_LIMIT
  const background = stopPercent(effectiveBackgroundLimit(settings)) ?? null
  const ownPause = stopPercent(own.pause)
  const ownCap = capTokens(own.cap)
  return {
    result: [
      `Plan limits for ${automation.name}`,
      pauseSummary(background, ownPause),
      ownCap === undefined ? "No cap per run" : `At most ${countOf(ownCap, "token")} per run`
    ].join("\n"),
    preview: "Limits saved",
    data: {
      automation_ref: automationRef,
      pause_at_percent: ownPause ?? null,
      effective_pause_at_percent:
        ownPause === undefined || (background !== null && background < ownPause)
          ? background
          : ownPause,
      max_tokens_per_run: ownCap ?? null
    }
  }
}

export const automationTools = Effect.gen(function* () {
  return makeAutomationTools({
    store: yield* AutomationCatalog,
    runNow: (yield* AutomationQueue).requestRun,
    sessions: yield* SessionQueries,
    sessionStore: yield* SessionStore,
    models: yield* ModelStore,
    policy: yield* ApprovalPolicyStore,
    limits: yield* LimitSettingsStore,
    apps: (yield* McpConnections).snapshot,
    signals: Option.getOrUndefined(yield* Effect.serviceOption(SignalsService)),
    handlers: Option.getOrUndefined(yield* Effect.serviceOption(AutomationEventHandlers))
  })
})
