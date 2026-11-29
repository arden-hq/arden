import {
  GMAIL_SEND,
  TOOL_DATA,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_SOURCE,
  TOOL_TITLE,
  toolKindOf,
  toolRetry
} from "@arden-hq/protocol/chat"
import { isJsonObject, type JsonObject } from "../../json.js"
import { upgradeQuestionData } from "../../runs/stored-question-data.js"

type ToolUpgrade = (event: JsonObject) => JsonObject

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined
const omit = (e: JsonObject, keys: string): JsonObject => {
  const drop = new Set(keys.split(" "))
  return Object.fromEntries(Object.entries(e).filter(([k]) => !drop.has(k)))
}
const withExecution: ToolUpgrade = (e) => ({
  ...e,
  execution:
    e["execution"] === TOOL_EXECUTION.provider ? TOOL_EXECUTION.provider : TOOL_EXECUTION.runtime
})
const toolData = (v: unknown) =>
  isJsonObject(v) ? { kind: TOOL_DATA.attached, value: v } : { kind: TOOL_DATA.none }
const labelled = (v: unknown, plain: string, named: string, key: string): JsonObject => {
  const name = text(v)
  return name === undefined ? { kind: plain } : { kind: named, [key]: name }
}

const toolStart: ToolUpgrade = (e) => {
  if (isJsonObject(e["parent"])) return { ...e, kind: toolKindOf(e["kind"]) }
  const pres = e["presentation"]
  return {
    ...withExecution(omit(e, "parent_id display_title timestamp icon noun source")),
    parent: labelled(e["parent_id"], TOOL_PARENT.root, TOOL_PARENT.child, "parent_id"),
    display_name: text(e["display_name"]) ?? text(e["tool_call_name"]) ?? "",
    title: labelled(e["display_title"], TOOL_TITLE.untitled, TOOL_TITLE.titled, "text"),
    kind: toolKindOf(e["kind"]),
    icon: labelled(e["icon"], TOOL_ICON.plain, TOOL_ICON.icon, "name"),
    noun: labelled(e["noun"], TOOL_NOUN.unnamed, TOOL_NOUN.noun, "text"),
    source: labelled(e["source"], TOOL_SOURCE.unsourced, TOOL_SOURCE.source, "name"),
    presentation:
      pres === TOOL_PRESENTATION.conversation || pres === TOOL_PRESENTATION.status
        ? pres
        : TOOL_PRESENTATION.work
  }
}

const toolResult: ToolUpgrade = (e) => {
  const upgraded: JsonObject = isJsonObject(e["gmail_send"])
    ? { ...e, kind: toolKindOf(e["kind"]) }
    : {
        ...withExecution(
          omit(
            e,
            "retryable gmail_send_receipt outcome role raw_ref content_sha256 content_bytes retention_class"
          )
        ),
        content: typeof e["content"] === "string" ? e["content"] : "",
        preview: typeof e["preview"] === "string" ? e["preview"] : "",
        display_name: text(e["display_name"]) ?? text(e["name"]) ?? "",
        kind: toolKindOf(e["kind"]),
        is_error: e["is_error"] === true,
        retry: toolRetry(typeof e["retryable"] === "boolean" ? e["retryable"] : null),
        duration_ms: typeof e["duration_ms"] === "number" ? e["duration_ms"] : 0,
        data: toolData(e["data"]),
        source_refs: Array.isArray(e["source_refs"]) ? e["source_refs"] : [],
        gmail_send: isJsonObject(e["gmail_send_receipt"])
          ? { kind: GMAIL_SEND.confirmed, receipt: e["gmail_send_receipt"] }
          : { kind: GMAIL_SEND.unconfirmed }
      }
  const data = upgraded["data"]
  if (!isJsonObject(data) || data["kind"] !== TOOL_DATA.attached || !isJsonObject(data["value"]))
    return upgraded
  return {
    ...upgraded,
    data: { kind: TOOL_DATA.attached, value: upgradeQuestionData(data["value"]) }
  }
}

export const storedToolEventUpgrades = {
  TOOL_CALL_START: toolStart,
  TOOL_CALL_ARGS: withExecution,
  TOOL_CALL_OUTPUT_DELTA: withExecution,
  TOOL_CALL_PROGRESS: (e: JsonObject): JsonObject =>
    "execution" in e ? e : { ...withExecution(e), data: toolData(e["data"]) },
  TOOL_CALL_WAITING: withExecution,
  TOOL_CALL_END: withExecution,
  TOOL_CALL_RESULT: toolResult
} as const
