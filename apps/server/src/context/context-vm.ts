import { cutText } from "@arden-hq/std/text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  analyzeBlocks,
  blockKind,
  blockText,
  estimatePinTokens,
  isPinBlock,
  placeCollapsedBlocks,
  type BlockMessage,
  type ContextBlock,
  type ContextVmOps
} from "../persistence/context-vm/model.js"
import { estimateHistoryTokens } from "./planner.js"

const MAX_PINNED_TOKENS = 32_000
const PIN_WINDOW_SHARE = 0.25
const PREVIEW_CHARS = 160

export const pinBudgetTokens = (contextWindow: number | undefined): number =>
  contextWindow === undefined
    ? MAX_PINNED_TOKENS
    : Math.max(1, Math.min(MAX_PINNED_TOKENS, Math.floor(contextWindow * PIN_WINDOW_SHARE)))

export const contextBlocks = (
  messages: ReadonlyArray<BlockMessage>,
  ops: ContextVmOps,
  budgetTokens?: number
): ReadonlyArray<ContextBlock> => {
  const analysis = analyzeBlocks(messages)
  const leaving = new Set([
    ...ops.tombstones.map((tombstone) => tombstone.blockId),
    ...ops.collapses.flatMap((collapse) => collapse.blockIds)
  ])
  let remainingPinBudget = budgetTokens ?? Number.POSITIVE_INFINITY
  return placeCollapsedBlocks(messages).flatMap((message) => {
    const blockId = message.message_id
    if (blockId === undefined || message.role === ROLE.system) return []
    const pinned = isPinBlock(message)
    let omitted = false
    if (pinned && budgetTokens !== undefined) {
      const tokens = estimatePinTokens(blockText(message.content))
      if (tokens > remainingPinBudget) omitted = true
      else remainingPinBudget -= tokens
    }
    return [
      {
        blockId,
        role: message.role,
        kind: blockKind(message),
        approxTokens: estimateHistoryTokens([message]),
        pinned,
        ...(omitted ? { omitted: true } : {}),
        tombstoned: leaving.has(blockId),
        openToolCall: analysis.open.has(blockId),
        preview: cutText(blockText(message.content).replace(/\s+/g, " ").trim(), PREVIEW_CHARS)
      }
    ]
  })
}
