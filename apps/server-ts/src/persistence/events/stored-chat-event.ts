import { PROVIDER_COST, type ChatProjectionEvent } from "@arden-hq/protocol"
import {
  APPROVAL_ASKED,
  APPROVAL_ASKER,
  APPROVAL_CARD,
  APPROVAL_DIFF,
  APPROVAL_GRANT_FOLDER,
  APPROVAL_PREVIEW,
  AUTOMATION_PROMPT,
  CONNECTION_ACCOUNT,
  CONTENT_START,
  CONTEXT_SIZE,
  DECISION_ROUTE_SOURCE,
  MESSAGE_CLOSURE,
  RUN_ACTIVITY_TARGET,
  RUN_CAUSE,
  RUN_USAGE,
  SESSION_NAME,
  TODO_EXPLANATION,
  TOKEN_USAGE_SCOPE,
  isTokenUsageScope
} from "@arden-hq/protocol/chat"
import {
  ApprovalActionsDescriptorSchema,
  ApprovalPresentationSchema,
  ChatProjectionEventSchema
} from "@arden-hq/protocol/effect/chat"
import { RuleSavedInSchema } from "@arden-hq/protocol/effect/runs"
import { type Effect, Option, Schema } from "effect"
import { isJsonObject, JsonObjectSchema, type JsonObject } from "../json.js"
import { buildApprovalActions } from "../tools/approval-actions.js"
import { storedApprovalPresentation } from "../tools/approval-draft.js"
import {
  StoredAgentResultSchema,
  StoredInteractionSenderSchema,
  wireAgentResult,
  wireSender
} from "../transcript/interaction.js"
import { storedToolEventUpgrades } from "./stored-tool-event.js"

type Upgrade = (event: JsonObject, sessionId: string) => JsonObject

const omit = (e: JsonObject, keys: string): JsonObject => {
  const drop = new Set(keys.split(" "))
  return Object.fromEntries(Object.entries(e).filter(([k]) => !drop.has(k)))
}
const strOr = (v: unknown, fb: string): string => (typeof v === "string" ? v : fb)
const numOr = (v: unknown): number => (typeof v === "number" ? v : 0)
const tStr = (v: unknown, s: string, k: string, n: string): JsonObject =>
  typeof v === "string" ? { kind: s, [k]: v } : { kind: n }
const tNum = (v: unknown, s: string, k: string, n: string): JsonObject =>
  typeof v === "number" ? { kind: s, [k]: v } : { kind: n }
const tObj = (v: unknown, s: string, k: string, n: string): JsonObject =>
  isJsonObject(v) ? { kind: s, [k]: v } : { kind: n }
const tagText = (v: unknown, kind: string, k: string): string | null =>
  isJsonObject(v) && v["kind"] === kind && typeof v[k] === "string" ? v[k] : null

const asJson = Schema.decodeUnknownSync(JsonObjectSchema)
const isWirePres = Schema.is(ApprovalPresentationSchema)
const isWireActions = Schema.is(ApprovalActionsDescriptorSchema)
const RulePlaces = Schema.Array(RuleSavedInSchema)

const withRoute: Upgrade = (e, sid) =>
  isJsonObject(e["decision_route"])
    ? e
    : {
        ...e,
        decision_route: {
          source_kind: "run",
          source_session_id: strOr(e["session_id"], sid),
          basis: "source_v1"
        }
      }

const legacyApproval: Upgrade = (e, sid) =>
  withRoute(
    {
      ...omit(e, "asked_at content_preview path scope expires_at presentation work"),
      session_id: strOr(e["session_id"], sid),
      action: strOr(e["action"], ""),
      asked: tStr(e["asked_at"], APPROVAL_ASKED.recorded, "at", APPROVAL_ASKED.unrecorded),
      preview: tStr(e["content_preview"], APPROVAL_PREVIEW.preview, "text", APPROVAL_PREVIEW.none),
      diff: tStr(e["diff"], APPROVAL_DIFF.diff, "patch", APPROVAL_DIFF.none),
      rule_places: Array.isArray(e["rule_places"]) ? e["rule_places"] : [],
      can_attach_folder_to_space: e["can_attach_folder_to_space"] === true,
      grant_folder: tStr(
        e["grant_folder"],
        APPROVAL_GRANT_FOLDER.folder,
        "folder",
        APPROVAL_GRANT_FOLDER.none
      ),
      card: tObj(e["presentation"], APPROVAL_CARD.presented, "presentation", APPROVAL_CARD.plain),
      asker: tObj(e["work"], APPROVAL_ASKER.work, "work", APPROVAL_ASKER.chat)
    },
    sid
  )

const approvalNeeded: Upgrade = (raw, sid) => {
  let e = "asked" in raw ? raw : legacyApproval(raw, sid)
  const card = e["card"]
  if (
    isJsonObject(card) &&
    card["kind"] === APPROVAL_CARD.presented &&
    !isWirePres(card["presentation"])
  ) {
    const pres = storedApprovalPresentation(card["presentation"])
    e = {
      ...e,
      card:
        pres === undefined
          ? { kind: APPROVAL_CARD.plain }
          : { kind: APPROVAL_CARD.presented, presentation: asJson(pres) }
    }
  }
  if (isWireActions(e["actions"])) return e
  const curCard = e["card"]
  const route = e["decision_route"]
  return {
    ...e,
    actions: asJson(
      buildApprovalActions({
        toolName: strOr(e["name"], ""),
        action: strOr(e["action"], ""),
        source:
          isJsonObject(route) && route["source_kind"] === DECISION_ROUTE_SOURCE.deferred
            ? DECISION_ROUTE_SOURCE.deferred
            : DECISION_ROUTE_SOURCE.run,
        preview: tagText(e["preview"], APPROVAL_PREVIEW.preview, "text"),
        diff: tagText(e["diff"], APPROVAL_DIFF.diff, "patch"),
        presentation:
          isJsonObject(curCard) &&
          curCard["kind"] === APPROVAL_CARD.presented &&
          isWirePres(curCard["presentation"])
            ? curCard["presentation"]
            : undefined,
        rulePlaces: Option.getOrElse(
          Schema.decodeUnknownOption(RulePlaces)(e["rule_places"]),
          () => []
        ),
        canAttachFolderToSpace: e["can_attach_folder_to_space"] === true
      })
    )
  }
}

const storedCause = (c: JsonObject): JsonObject => {
  if (c["kind"] === RUN_CAUSE.agentResult) {
    const r = Schema.decodeUnknownOption(StoredAgentResultSchema)(c["agent_result"])
    return Option.isSome(r) ? { ...c, agent_result: asJson(wireAgentResult(r.value)) } : c
  }
  if (c["kind"] !== RUN_CAUSE.interaction) return c
  const i = c["interaction"]
  const s = Schema.decodeUnknownOption(StoredInteractionSenderSchema)(i)
  return Option.isSome(s) && isJsonObject(i)
    ? { ...c, interaction: asJson({ ...wireSender(s.value), content: i["content"] ?? "" }) }
    : c
}

const legacyRunStarted = (e: JsonObject): JsonObject => {
  const [task, name] = [e["automation_task_id"], e["automation_name"]]
  return {
    ...omit(
      e,
      "question_answer agent_result interaction update is_meta_run meta_client_id integrations integration_errors session_name automation_task_id automation_name automation_prompt automation_context_mode"
    ),
    causes: [
      ...(isJsonObject(e["question_answer"])
        ? [
            {
              kind: RUN_CAUSE.questionAnswer,
              question_id: e["question_answer"]["question_id"] ?? null
            }
          ]
        : []),
      ...(isJsonObject(e["agent_result"])
        ? [{ kind: RUN_CAUSE.agentResult, agent_result: e["agent_result"] }]
        : []),
      ...(isJsonObject(e["interaction"])
        ? [{ kind: RUN_CAUSE.interaction, interaction: e["interaction"] }]
        : []),
      ...(isJsonObject(e["update"]) ? [{ kind: RUN_CAUSE.update, update: e["update"] }] : []),
      ...(typeof task === "string" && typeof name === "string"
        ? [
            {
              kind: RUN_CAUSE.automation,
              task_id: task,
              name,
              prompt: tStr(
                e["automation_prompt"],
                AUTOMATION_PROMPT.own,
                "text",
                AUTOMATION_PROMPT.delegated
              ),
              context_mode: strOr(e["automation_context_mode"], "continue")
            }
          ]
        : [])
    ]
  }
}

const eventUsage = (u: JsonObject): JsonObject => {
  if (isJsonObject(u["cost"])) return u
  const [prompt, completion, cache_read, cache_write] = [
    numOr(u["prompt"]),
    numOr(u["completion"]),
    numOr(u["cache_read"]),
    numOr(u["cache_write"])
  ]
  return {
    ...omit(u, "cost exclusive_cost"),
    prompt,
    completion,
    total:
      typeof u["total"] === "number" ? u["total"] : prompt + completion + cache_read + cache_write,
    cache_read,
    cache_write,
    cost: tNum(u["cost"], PROVIDER_COST.reported, "usd", PROVIDER_COST.unreported)
  }
}

const withContext = (e: JsonObject): JsonObject => ({
  context:
    "context" in e
      ? e["context"]
      : tNum(
          e["context_input_tokens"],
          CONTEXT_SIZE.measured,
          "input_tokens",
          CONTEXT_SIZE.unmeasured
        ),
  message_count: numOr(e["message_count"])
})

const messageEnd: Upgrade = (e) =>
  "closure" in e
    ? e
    : {
        ...omit(e, "content content_start_seq"),
        closure: tStr(e["content"], MESSAGE_CLOSURE.complete, "content", MESSAGE_CLOSURE.abandoned),
        content_start: tNum(
          e["content_start_seq"],
          CONTENT_START.anchored,
          "seq",
          CONTENT_START.unanchored
        )
      }

const upgrades: Partial<Record<ChatProjectionEvent["type"], Upgrade>> = {
  connection_needed: (e, sid) =>
    "account" in e
      ? withRoute(e, sid)
      : withRoute(
          {
            ...omit(e, "account_ref"),
            session_id: strOr(e["session_id"], sid),
            account: tStr(
              e["account_ref"],
              CONNECTION_ACCOUNT.account,
              "ref",
              CONNECTION_ACCOUNT.default
            )
          },
          sid
        ),
  approval_needed: approvalNeeded,
  approval_resolved: withRoute,
  connection_resolved: withRoute,
  TEXT_MESSAGE_END: messageEnd,
  REASONING_MESSAGE_END: messageEnd,
  todo_updated: (e) =>
    isJsonObject(e["explanation"])
      ? e
      : {
          ...e,
          tool_call_id:
            typeof e["tool_call_id"] === "string" ? e["tool_call_id"] : (e["run_id"] ?? null),
          explanation: tStr(e["explanation"], TODO_EXPLANATION.given, "text", TODO_EXPLANATION.none)
        },
  RUN_STARTED: (e) => {
    const u = Array.isArray(e["causes"]) ? e : legacyRunStarted(e)
    return Array.isArray(u["causes"])
      ? { ...u, causes: u["causes"].map((c) => (isJsonObject(c) ? storedCause(c) : c)) }
      : u
  },
  session_updated: (e) =>
    isJsonObject(e["name"])
      ? e
      : { ...e, name: tStr(e["name"], SESSION_NAME.named, "name", SESSION_NAME.unnamed) },
  RUN_FINISHED: (e) => {
    const u = e["usage"]
    let usage: JsonObject = { kind: RUN_USAGE.unmetered }
    if (isJsonObject(u)) {
      usage =
        u["kind"] === RUN_USAGE.unmetered
          ? u
          : {
              kind: RUN_USAGE.metered,
              usage: eventUsage(
                u["kind"] === RUN_USAGE.metered && isJsonObject(u["usage"]) ? u["usage"] : u
              )
            }
    }
    return { ...omit(e, "context_input_tokens"), usage, ...withContext(e) }
  },
  RUN_ERROR: (e) => ({
    ...omit(e, "debug_id recoverable"),
    code: strOr(e["code"], "provider_error")
  }),
  token_usage: (e) => ({
    ...omit(e, "context_input_tokens cost task_id child_run_id"),
    usage: eventUsage(isJsonObject(e["usage"]) ? e["usage"] : {}),
    ...withContext(e),
    scope: isTokenUsageScope(e["scope"]) ? e["scope"] : TOKEN_USAGE_SCOPE.run
  }),
  run_activity: (e) =>
    "target" in e
      ? e
      : {
          ...omit(e, "tool_call_ids"),
          target: Array.isArray(e["tool_call_ids"])
            ? { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids: e["tool_call_ids"] }
            : { kind: RUN_ACTIVITY_TARGET.run }
        },
  thinking: (e) => ({ ...e, run_id: strOr(e["run_id"], "") }),
  ...storedToolEventUpgrades
}

export const decodeStoredChatEvent = (
  data: unknown,
  sessionId: string
): Effect.Effect<ChatProjectionEvent, Schema.SchemaError> => {
  const upgraded =
    isJsonObject(data) && typeof data["type"] === "string" && Object.hasOwn(upgrades, data["type"])
      ? (upgrades[data["type"] as ChatProjectionEvent["type"]]?.(data, sessionId) ?? data)
      : data
  return Schema.decodeUnknownEffect(ChatProjectionEventSchema)(upgraded)
}
