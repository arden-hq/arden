import { errorMessage } from "@arden-hq/std/errors"
import { Schema } from "effect"
import {
  managedOutputHandle,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import type { ServerToolRun, StageAgentContext } from "../chat/runner-contract.js"
import { makeStructuredDecisionModel, type DecisionModel } from "../models/decision-model.js"
import type { StructuredCompletion } from "../models/structured-completion.js"
import { importJsonSchema } from "../models/structured-output.js"
import { managedObjectRefParts } from "../persistence/managed-output/descriptor.js"
import { managedShortRef, readManagedShortRef } from "../persistence/managed-output/ref.js"
import { CODE_MODE_TOOL } from "../persistence/tools/tool-roles.js"
import {
  BLOB_TRUST,
  LLM_ROLE,
  codeModeCapabilitiesFor,
  type ScriptBlobMeta,
  type ScriptRlmHost
} from "../workflows/runtime/contract.js"
import { makeScriptContextHost, type ScriptContextDeps } from "./code-mode-context.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

const LLM_OUTPUT_TOKENS = 4_096
const LLM_MAX_TEXT_CHARS = 64_000

const isJson = Schema.is(Schema.Json)

type RlmOutputs = Pick<
  ManagedOutputWriter,
  "resolve" | "meta" | "countLines" | "readSlice" | "readLines" | "grep" | "localizeText"
>

export const makeScriptRlmHost = ({
  run,
  outputs,
  structured,
  decisionModel,
  context,
  readOnly = false
}: {
  readonly run: Pick<ServerToolRun, "sessionId" | "modelUsage">
  readonly outputs: RlmOutputs
  readonly structured: StructuredCompletion["Service"]
  readonly decisionModel?: DecisionModel
  readonly context: ScriptContextDeps
  readonly readOnly?: boolean
}): ScriptRlmHost => {
  const capabilities = codeModeCapabilitiesFor({ readOnly })
  const resolveOwned = async (ref: string): Promise<string> => {
    const source =
      readManagedShortRef(ref) === undefined
        ? ref
        : await outputs.resolve({ sessionId: run.sessionId, ref })
    const parts = source === undefined ? undefined : managedObjectRefParts(source)
    if (source === undefined || parts === undefined)
      throw toolRefusal(`${ref} is not a saved output of this chat`, "Saved output not found")
    return source
  }

  const mapReadError = (ref: string, cause: unknown): never => {
    throw toolRefusal(
      `${ref} cannot be read from this chat: ${errorMessage(cause)}`,
      "Saved output not readable"
    )
  }

  const blobMeta = async (ref: string): Promise<ScriptBlobMeta> => {
    const source = await resolveOwned(ref)
    const meta = await outputs
      .meta({ sessionId: run.sessionId, ref: source })
      .catch((cause: unknown) => mapReadError(ref, cause))
    return {
      ref: managedShortRef({ digest: meta.sha256, format: meta.format }),
      source: meta.ref,
      bytes: meta.bytes,
      format: meta.format,
      trust: meta.userAuthored === true ? BLOB_TRUST.user : BLOB_TRUST.untrusted
    }
  }
  return {
    context: makeScriptContextHost({
      sessionId: run.sessionId,
      deps: context,
      readOnly: !capabilities.allowContextEdit
    }),
    blobMeta,
    blobCountLines: (source) =>
      outputs
        .countLines({ sessionId: run.sessionId, ref: source })
        .catch((cause: unknown) => mapReadError(source, cause)),
    blobRead: ({ source, offset, limit }) =>
      outputs
        .readSlice({ sessionId: run.sessionId, ref: source, offset, limit })
        .catch((cause: unknown) => mapReadError(source, cause)),
    blobLines: ({ source, fromLine, count, maxChars }) =>
      outputs
        .readLines({ sessionId: run.sessionId, ref: source, fromLine, count, maxChars })
        .catch((cause: unknown) => mapReadError(source, cause)),
    blobGrep: ({ source, pattern, limit, ignoreCase, maxLineChars }) =>
      outputs
        .grep({ sessionId: run.sessionId, ref: source, pattern, limit, ignoreCase, maxLineChars })
        .catch((cause: unknown) => mapReadError(source, cause)),
    deliver: async ({ text, format, parentToolCallId }) => {
      if (!capabilities.allowDeliver)
        throw toolRefusal("This script cannot save outputs", "Saving unavailable")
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
    llm: async (request) => {
      const usage = run.modelUsage
      if (usage === undefined)
        throw toolRefusal("llm() is not available in this run", "LLM unavailable")
      const role = request.role === LLM_ROLE.main ? { chat: run.sessionId } : request.role
      if (request.schema === undefined) {
        return await runEffect(
          structured.runText({
            role,
            usage: { kind: "run", run: usage },
            system: request.system,
            user: request.user,
            maxOutputTokens: LLM_OUTPUT_TOKENS,
            maxCharacters: LLM_MAX_TEXT_CHARS,
            ...(request.reasoningEffort === undefined
              ? {}
              : { maxReasoningEffort: request.reasoningEffort }),
            signal: request.signal
          }),
          request.signal
        )
      }
      const output = llmOutput(request.schema)
      const value: unknown = await runEffect(
        structured.run({
          role,
          usage: { kind: "run", run: usage },
          system: request.system,
          user: request.user,
          output,
          outputName: "llm_result",
          maxOutputTokens: LLM_OUTPUT_TOKENS,
          ...(request.reasoningEffort === undefined
            ? {}
            : { maxReasoningEffort: request.reasoningEffort }),
          signal: request.signal
        }),
        request.signal
      )
      if (!isJson(value)) throw toolRefusal("llm returned a value that is not JSON", "Bad answer")
      return value
    },
    decide: async (request) => {
      const model =
        decisionModel ??
        (run.modelUsage === undefined
          ? undefined
          : makeStructuredDecisionModel({
              structured,
              usage: { kind: "run", run: run.modelUsage }
            }))
      if (model === undefined)
        throw toolRefusal("decide() is not available in this run", "Decision model unavailable")
      return model.decide(request)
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

const llmOutput = (schema: Readonly<Record<string, Schema.Json>>) => {
  try {
    return importJsonSchema({ ...schema })
  } catch (cause) {
    throw toolRefusal(
      `llm schema is not supported: ${errorMessage(cause)}`,
      "LLM schema unsupported"
    )
  }
}
