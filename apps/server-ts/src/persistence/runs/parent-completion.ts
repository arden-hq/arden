import { StopReason } from "@arden-hq/loop"
import type { InteractionOutcome } from "@arden-hq/protocol/chat"
import { RUN_STATUS } from "@arden-hq/protocol/runs"
import { INTERACTION_OUTCOME } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import { ENDING_DETAIL } from "./ending.js"
import { SERVER_RESTART_STOP_REASON, type ChatRunRecord } from "./model.js"
import { EXECUTION_OUTCOME, type ExecutionOutcome } from "./outcome-verdict.js"

type ReportState = "available" | "missing" | "no_change" | "waiting" | "damaged"

export interface ParentCompletion {
  readonly outcome: InteractionOutcome
  readonly label: string
  readonly text: string
  readonly reportState: ReportState
}

interface ParentCompletionInput extends Pick<ChatRunRecord, "runId" | "status" | "stopReason"> {
  readonly sessionRef: string
  readonly ending: ExecutionOutcome | undefined
  readonly noChangeReason: string | undefined
}

const make = (
  outcome: InteractionOutcome,
  label: string,
  text: string,
  reportState: ReportState = "available"
): ParentCompletion => ({ outcome, label, text, reportState })

const MISSING = make(
  INTERACTION_OUTCOME.needsAttention,
  "missing report",
  "Worker ended without a completion report. Inspect its run before claiming the assignment is complete.",
  "missing"
)

const completionOf = ({
  status,
  stopReason,
  ending,
  noChangeReason
}: ParentCompletionInput): ParentCompletion => {
  const text = ending?.text.trim() === "" ? "" : (ending?.text ?? "")
  const state: ReportState = ending?.detail === ENDING_DETAIL.damaged ? "damaged" : "available"
  const doneTurn = stopReason === null || stopReason === StopReason.END_TURN
  if (status === RUN_STATUS.cancelled || ending?.kind === EXECUTION_OUTCOME.cancelled)
    return make(INTERACTION_OUTCOME.cancelled, "cancelled", text || "Worker cancelled.", state)
  if (status === RUN_STATUS.interrupted && stopReason === SERVER_RESTART_STOP_REASON)
    return make(
      INTERACTION_OUTCOME.interrupted,
      "interrupted",
      text ||
        "Worker was interrupted by a server restart. Its assignment is not confirmed complete.",
      state
    )
  if (
    status === RUN_STATUS.error ||
    status === RUN_STATUS.interrupted ||
    ending?.kind === EXECUTION_OUTCOME.failed
  )
    return make(
      INTERACTION_OUTCOME.failed,
      "failed",
      text || "Worker failed without an error report.",
      state
    )
  if (ending?.detail === ENDING_DETAIL.damaged)
    return make(INTERACTION_OUTCOME.needsAttention, "needs attention", text, "damaged")
  if (ending === undefined) return MISSING
  switch (ending.kind) {
    case EXECUTION_OUTCOME.waiting:
      return make(
        INTERACTION_OUTCOME.needsAttention,
        "waiting",
        text || "Worker is waiting for an answer or approval.",
        "waiting"
      )
    case EXECUTION_OUTCOME.silent:
      if (ending.detail === ENDING_DETAIL.noChange) {
        const reason = noChangeReason === undefined ? "" : ` ${noChangeReason}`
        return make(
          doneTurn ? INTERACTION_OUTCOME.completed : INTERACTION_OUTCOME.needsAttention,
          "reported no change",
          [`No change reported.${reason}`, text].filter(Boolean).join("\n"),
          "no_change"
        )
      }
      return text === "" || ending.detail === ENDING_DETAIL.empty
        ? MISSING
        : make(INTERACTION_OUTCOME.needsAttention, "needs attention", text)
    case EXECUTION_OUTCOME.blocked:
      return text === ""
        ? MISSING
        : make(INTERACTION_OUTCOME.needsAttention, "needs attention", text)
    case EXECUTION_OUTCOME.finished:
      if (text === "") return MISSING
      return doneTurn
        ? make(INTERACTION_OUTCOME.completed, "completed", text)
        : make(INTERACTION_OUTCOME.needsAttention, "needs attention", text)
  }
}

export const parentCompletion = (input: ParentCompletionInput): ParentCompletion => {
  const report = completionOf(input)
  return {
    ...report,
    text: cutText(report.text, 24_000, {
      suffix: `\n[Report shortened. Inspect run_id ${JSON.stringify(input.runId)}; use session_read with session_ref ${JSON.stringify(input.sessionRef)} and view "actions" for execution evidence.]`
    })
  }
}
