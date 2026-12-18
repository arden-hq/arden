import { errorMessage } from "@arden-hq/std/errors"
import { Schema } from "effect"
import {
  managedOutputHandle,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import type { ServerToolRun, StageAgentContext } from "../chat/runner-contract.js"
import type { StructuredCompletion } from "../models/structured-completion.js"
import { importJsonSchema } from "../models/structured-output.js"
import { managedObjectRefParts } from "../persistence/managed-output/descriptor.js"
import { managedShortRef, readManagedShortRef } from "../persistence/managed-output/ref.js"
import { CODE_MODE_TOOL } from "../persistence/tools/tool-roles.js"
import { BLOB_TRUST, type ScriptBlob, type ScriptRlmHost } from "../workflows/runtime/contract.js"
import { MAX_SCRIPT_BLOB_BYTES } from "../workflows/runtime/script-rlm.js"
import { makeScriptContextHost, type ScriptContextDeps } from "./code-mode-context.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

const DECIDER_OUTPUT_TOKENS = 4_096

const isJson = Schema.is(Schema.Json)

type RlmOutputs = Pick<ManagedOutputWriter, "resolve" | "read" | "size" | "localizeText">

export const makeScriptRlmHost = ({
  run,
  outputs,
  structured,
  context,
  readOnly = false
}: {
  readonly run: Pick<ServerToolRun, "sessionId" | "modelUsage">
  readonly outputs: RlmOutputs
  readonly structured: StructuredCompletion["Service"]
  readonly context: ScriptContextDeps
  readonly readOnly?: boolean
}): ScriptRlmHost => {
  const blob = async (ref: string): Promise<ScriptBlob> => {
    const source =
      readManagedShortRef(ref) === undefined
        ? ref
        : await outputs.resolve({ sessionId: run.sessionId, ref })
    const parts = source === undefined ? undefined : managedObjectRefParts(source)
    if (source === undefined || parts === undefined)
      throw toolRefusal(`${ref} is not a saved output of this chat`, "Saved output not found")
    const size = await outputs.size({ sessionId: run.sessionId, ref: source })
    if (size !== undefined && size > MAX_SCRIPT_BLOB_BYTES)
      throw toolRefusal("Saved output is too large for Code Mode", "Use file_read for slices")
    const text = await outputs
      .read({ sessionId: run.sessionId, ref: source })
      .catch((cause: unknown) => {
        throw toolRefusal(
          `${ref} cannot be read from this chat: ${errorMessage(cause)}`,
          "Saved output not readable"
        )
      })
    return {
      ref: managedShortRef(parts),
      source,
      text,
      format: parts.format,
      trust: BLOB_TRUST.untrusted
    }
  }
  return {
    context: makeScriptContextHost({
      sessionId: run.sessionId,
      deps: context,
      readOnly
    }),
    blob,
    deliver: async ({ text, format, parentToolCallId }) => {
      if (readOnly)
        throw toolRefusal("Research Code Mode cannot save outputs", "Saving unavailable")
      const saved = await outputs.localizeText({
        sessionId: run.sessionId,
        text,
        format,
        source: { kind: "tool", name: CODE_MODE_TOOL, call_id: parentToolCallId },
        force: true
      })
      if (saved.descriptor === null)
        throw new Error("Managed-output publication did not return a descriptor")
      return {
        ref: managedOutputHandle(saved.descriptor),
        source: saved.descriptor.ref,
        bytes: saved.descriptor.bytes
      }
    },
    decide: async (request) => {
      const usage = run.modelUsage
      if (usage === undefined)
        throw toolRefusal("decider() is not available in this run", "Decider unavailable")
      const output = deciderOutput(request.schema)
      const value: unknown = await runEffect(
        structured.run({
          role: request.role,
          usage: { kind: "run", run: usage },
          system: request.system,
          user: request.user,
          output,
          outputName: "decision",
          maxOutputTokens: DECIDER_OUTPUT_TOKENS,
          maxReasoningEffort: "none",
          signal: request.signal
        }),
        request.signal
      )
      if (!isJson(value))
        throw toolRefusal("decider returned a value that is not JSON", "Bad answer")
      return value
    }
  }
}

export const stageSharedOutputs =
  ({
    outputs,
    parentSessionId,
    refs,
    signal
  }: {
    readonly outputs: Pick<ManagedOutputWriter, "grantToNewSession" | "removeOwner">
    readonly parentSessionId: string
    readonly refs: ReadonlyArray<string>
    readonly signal: AbortSignal | undefined
  }): StageAgentContext =>
  async (childSessionId) => {
    signal?.throwIfAborted()
    await outputs.grantToNewSession({ parentSessionId, childSessionId, refs })
    const discard = () => outputs.removeOwner(childSessionId)
    if (signal?.aborted === true) {
      await discard()
      signal.throwIfAborted()
    }
    return { discard, signal }
  }

const deciderOutput = (schema: Readonly<Record<string, Schema.Json>>) => {
  try {
    return importJsonSchema({ ...schema })
  } catch (cause) {
    throw toolRefusal(
      `decider schema is not supported: ${errorMessage(cause)}`,
      "Decider schema unsupported"
    )
  }
}
