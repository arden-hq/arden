import { toError } from "@arden-hq/std/errors"
import type { Schema } from "effect"
import {
  isContextVmMode,
  MAX_COLLAPSE_SUMMARY_CHARS,
  MAX_CONTEXT_VM_BLOCKS
} from "../../persistence/context-vm/model.js"
import { workflowHash } from "../identity.js"
import type { ScriptBlob, ScriptRlmHost } from "./contract.js"
import {
  MAX_PIN_SLICE_CHARS,
  optionalText,
  requiredText,
  settle,
  wholeNumber
} from "./script-rlm.js"

const CONTEXT_OPS = ["list", "pin", "unpin", "drop", "collapse", "flush", "mode"] as const
type ContextOp = (typeof CONTEXT_OPS)[number]

const MAX_TARGET_CHARS = 2_000
const MAX_LABEL_CHARS = 200

type ScriptContextCall = (
  args: Readonly<Record<string, Schema.Json>>,
  signal: AbortSignal
) => Promise<Schema.Json>

type ContextJournal = (op: string, apply: () => Promise<Schema.Json>) => Promise<Schema.Json>

export const makeScriptContext = (
  host: ScriptRlmHost | undefined,
  readBlobSlice: (
    ref: string,
    offset: number,
    limit: number,
    signal: AbortSignal
  ) => Promise<Pick<ScriptBlob, "ref" | "text">>,
  journal: ContextJournal | undefined
): ScriptContextCall => {
  const apply = applyContextOp(host, readBlobSlice)
  return (args, signal) => {
    const operation = CONTEXT_OPS.find((candidate) => candidate === args["op"])
    if (journal === undefined || operation === undefined) return apply(args, signal)
    const key = `ctx.${operation}:${workflowHash({ op: operation, args }).slice(0, 16)}`
    return journal(key, () => apply(args, signal)).catch((cause: unknown) =>
      settle(() => Promise.reject(toError(cause)))
    )
  }
}

const applyContextOp =
  (
    host: ScriptRlmHost | undefined,
    readBlobSlice: (
      ref: string,
      offset: number,
      limit: number,
      signal: AbortSignal
    ) => Promise<Pick<ScriptBlob, "ref" | "text">>
  ): ScriptContextCall =>
  (args, signal) =>
    settle(async () => {
      signal.throwIfAborted()
      const operation = contextOp(args["op"])
      if (host === undefined) throw new Error("ctx is not available in this script")
      const context = host.context
      switch (operation) {
        case "list":
          return context.list(signal)
        case "pin": {
          const ref = requiredText(args["ref"], "ctx.pin ref", MAX_TARGET_CHARS)
          const offset = wholeNumber(args["offset"], "ctx.pin offset", 0)
          const limit =
            args["limit"] === undefined || args["limit"] === null
              ? undefined
              : wholeNumber(args["limit"], "ctx.pin limit", 0)
          const label = optionalText(args["label"], "ctx.pin label", MAX_LABEL_CHARS)
          const requestedLimit = Math.min(limit ?? MAX_PIN_SLICE_CHARS, MAX_PIN_SLICE_CHARS)
          const blob = await readBlobSlice(ref, offset, requestedLimit, signal)
          signal.throwIfAborted()
          return context.pin({ blob, offset, limit, label }, signal)
        }
        case "unpin":
          return context.unpin(
            requiredText(args["target"], "ctx.unpin target", MAX_TARGET_CHARS),
            signal
          )
        case "drop":
          return context.drop(
            requiredText(args["blockId"], "ctx.drop blockId", MAX_TARGET_CHARS),
            signal
          )
        case "collapse":
          return context.collapse(
            {
              blockIds: blockIds(args["blockIds"]),
              summary: requiredText(
                args["summary"],
                "ctx.collapse summary",
                MAX_COLLAPSE_SUMMARY_CHARS
              )
            },
            signal
          )
        case "flush":
          return context.flush(signal)
        case "mode": {
          const mode = args["mode"]
          if (!isContextVmMode(mode))
            throw new TypeError('ctx.setMode takes "epoch" or "immediate"')
          return context.setMode(mode, signal)
        }
      }
    })

const contextOp = (value: Schema.Json | undefined): ContextOp => {
  const operation = CONTEXT_OPS.find((candidate) => candidate === value)
  if (operation === undefined) throw new TypeError("Unknown ctx operation")
  return operation
}

const blockIds = (value: Schema.Json | undefined): ReadonlyArray<string> => {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("ctx.collapse takes a non-empty array of block ids")
  if (value.length > MAX_CONTEXT_VM_BLOCKS)
    throw new RangeError(`ctx.collapse takes at most ${MAX_CONTEXT_VM_BLOCKS} block ids`)
  return value.map((id) => requiredText(id, "ctx.collapse block id", MAX_TARGET_CHARS))
}
