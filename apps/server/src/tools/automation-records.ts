import type { ToolExecutionError } from "@arden-hq/loop"
import type { Automation } from "@arden-hq/protocol/automations"
import { Effect } from "effect"
import type { AutomationCatalog } from "../persistence/automations/catalog.js"
import type { AutomationStoreError } from "../persistence/automations/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { RECORDED_HISTORY_THROUGH } from "../persistence/history.js"
import type { SessionListEntry, SessionStore } from "../persistence/sessions/store.js"
import type { MakeMutationReceiptInput } from "../persistence/tools/mutation-receipt.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import { runEffect, runTool } from "./tool-kit.js"

const FAILURE_PREVIEW: Record<AutomationStoreError["reason"], string> = {
  [STORE_REASON.invalid]: "Invalid Automation request",
  [STORE_REASON.not_found]: "Automation not found",
  [STORE_REASON.conflict]: "Automation changed",
  [STORE_REASON.corrupt]: "Automation data is corrupt",
  [STORE_REASON.storage]: "Automations unavailable"
}

export const storeFailure = (error: AutomationStoreError): ToolExecutionError =>
  toolFailure(error, FAILURE_PREVIEW[error.reason])

export const resolveAutomation = async (
  store: AutomationCatalog["Service"],
  automationRef: string,
  signal: AbortSignal
): Promise<Automation> => {
  const automations = await runTool(store.list(), signal, storeFailure)
  const automation = automations.find((candidate) => candidate.automation_ref === automationRef)
  if (automation !== undefined) return automation
  throw toolRefusal(`No Automation ${automationRef}`, "Automation not found")
}

export const lastAutomationVersion = (
  store: AutomationCatalog["Service"],
  automation: Pick<Automation, "task_id">,
  signal: AbortSignal
): Promise<number | undefined> =>
  runEffect(
    store
      .history({
        id: automation.task_id,
        after_version: 0,
        limit: 1,
        through: RECORDED_HISTORY_THROUGH.head
      })
      .pipe(
        Effect.map((page) => page.through_version),
        Effect.orElseSucceed(() => undefined)
      ),
    signal
  )

type Resource = Extract<
  MakeMutationReceiptInput["resource"],
  { readonly kind: "versioned_resource" | "target" }
>

interface NamedAutomation {
  readonly task_id: string
  readonly automation_ref: string
  readonly name: string
}

const automationLabel = (automation: NamedAutomation, title: string) => ({
  resourceRef: `automation:${automation.task_id}`,
  domain: "automation" as const,
  title,
  href: `arden:automation/${encodeURIComponent(automation.automation_ref)}`
})

export const automationResource = (
  automation: NamedAutomation,
  title: string = automation.name
): Resource => ({ kind: "target", ...automationLabel(automation, title) })

export const deletedAutomationResource = (
  automation: NamedAutomation,
  lastVersion: number | undefined
): Resource =>
  lastVersion === undefined || lastVersion < 1
    ? automationResource(automation)
    : {
        kind: "versioned_resource",
        ...automationLabel(automation, automation.name),
        beforeVersion: String(lastVersion),
        afterVersion: "absent"
      }

export const resolveChatRef = async (
  store: SessionStore["Service"],
  sessionRef: string,
  signal: AbortSignal
): Promise<SessionListEntry> => {
  const [session] = await runTool(
    store.list({ sessionRef, scope: "all", limit: 1 }),
    signal,
    "Chat unavailable"
  )
  if (session !== undefined) return session
  throw toolRefusal(`No active Chat ${sessionRef}`, "Chat not found")
}
