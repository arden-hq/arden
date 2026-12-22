import { randomUUID } from "node:crypto"
import { contextBlocks, pinBudgetTokens } from "../context/context-vm.js"
import {
  estimatePinTokens,
  pinBlockContent,
  type ContextVmMode
} from "../persistence/context-vm/model.js"
import type { ContextVmStore } from "../persistence/context-vm/store.js"
import { managedObjectRefParts } from "../persistence/managed-output/descriptor.js"
import { managedShortRef } from "../persistence/managed-output/ref.js"
import type { ScriptContextHost } from "../workflows/runtime/contract.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

export interface ScriptContextDeps {
  readonly store: ContextVmStore["Service"]
  readonly defaultMode: ContextVmMode
  readonly contextWindow: () => Promise<number | undefined>
}

export const makeScriptContextHost = ({
  sessionId,
  deps,
  readOnly
}: {
  readonly sessionId: string
  readonly deps: ScriptContextDeps
  readonly readOnly: boolean
}): ScriptContextHost => {
  const writable = (api: string): void => {
    if (readOnly)
      throw toolRefusal(
        `Research Code Mode cannot call ${api}; it can list, pin and unpin its own context`,
        "Context change unavailable"
      )
  }
  return {
    list: async (signal) => {
      const [view, window] = await Promise.all([
        runEffect(deps.store.view({ sessionId, defaultMode: deps.defaultMode }), signal),
        deps.contextWindow()
      ])
      return contextBlocks(view.messages, view.state, pinBudgetTokens(window)).map((block) => ({
        ...block
      }))
    },
    pin: async (request, signal) => {
      const { blob } = request
      const content = request.limit === undefined ? blob.text : blob.text.slice(0, request.limit)
      if (content.length === 0)
        throw toolRefusal(`${blob.ref} has no text at offset ${request.offset}`, "Nothing to pin")
      const pin = {
        pinId: `pin_${randomUUID()}`,
        ref: blob.ref,
        offset: request.offset,
        limit: content.length,
        label: request.label,
        content
      }
      const result = await runEffect(
        deps.store.pin({
          sessionId,
          pin: { ...pin, approxTokens: estimatePinTokens(pinBlockContent(pin)) },
          budgetTokens: pinBudgetTokens(await deps.contextWindow())
        }),
        signal
      )
      if (result.kind === "over_budget")
        throw toolRefusal(
          `Pinning needs about ${result.requestedTokens} tokens, and ${result.usedTokens} of ${result.budgetTokens} pinned tokens are in use. Unpin something or pin a smaller slice.`,
          "Pin budget full"
        )
      return {
        pinId: result.pin.pinId,
        ref: result.pin.ref,
        offset: result.pin.offset,
        limit: result.pin.limit,
        label: result.pin.label ?? null,
        approxTokens: result.pin.approxTokens,
        usedTokens: result.usedTokens,
        budgetTokens: result.budgetTokens
      }
    },
    unpin: async (target, signal) => {
      const ref = managedObjectRefParts(target)
      const change = await runEffect(
        deps.store.unpin({ sessionId, target: ref === undefined ? target : managedShortRef(ref) }),
        signal
      )
      if (change.kind === "refused") {
        const reason = readOnly
          ? change.reason
          : `${change.reason}. Use ctx.drop(blockId) to remove a finished context block.`
        throw toolRefusal(reason, "Cannot unpin")
      }
      return { unpinned: [...change.pinIds], tombstoned: [...change.blockIds] }
    },
    drop: async (blockId, signal) => {
      writable("ctx.drop")
      const change = await runEffect(deps.store.drop({ sessionId, blockId }), signal)
      if (change.kind === "refused") throw toolRefusal(change.reason, "Cannot drop this block")
      return { tombstoned: [...change.blockIds] }
    },
    collapse: async ({ blockIds, summary }, signal) => {
      writable("ctx.collapse")
      const collapseId = `collapse_${randomUUID()}`
      const change = await runEffect(
        deps.store.collapse({ sessionId, collapseId, blockIds, summary }),
        signal
      )
      if (change.kind === "refused") throw toolRefusal(change.reason, "Cannot collapse")
      return { collapseId, blockIds: [...change.blockIds] }
    },
    flush: async (signal) => {
      writable("ctx.flush")
      await runEffect(deps.store.requestFlush(sessionId), signal)
      return { flushRequested: true }
    },
    setMode: async (mode, signal) => {
      writable("ctx.setMode")
      await runEffect(deps.store.setMode({ sessionId, mode }), signal)
      return { mode }
    }
  }
}
