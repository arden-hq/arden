import {
  APPROVAL_MODE,
  PERMISSION_PATH_ACCESS,
  PERMISSION_RULE_DECISION,
  type ApprovalMode
} from "@arden-hq/protocol/permissions"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect, Schema } from "effect"
import { readFile, stat } from "node:fs/promises"

import { ConversationArtifacts } from "../artifacts/conversation.js"
import { ManagedOutputs } from "../artifacts/managed-output/managed-output.js"
import { PermissionRules } from "../persistence/permissions/rules.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { mutationReceiptHost } from "../persistence/tools/mutation-receipt.js"
import { DataRoot } from "../runtime/data-root.js"
import {
  insideLocalFolder,
  pathRuleFor,
  type LocalPathPolicy,
  type LocalPathServices,
  type SessionPathPolicy
} from "../storage/local-paths.js"
import { atomicCompareAndSwap, LocalRevisionConflict } from "../storage/local-revision.js"
import { boundedDiff, createBoundedDiff, DIFF_UNAVAILABLE } from "./bounded-diff.js"
import { defineServerTool, type ServerApprovalPrompt, type ServerTool } from "./define.js"
import { cwdFor, displayFor, filesystemError, PathSchema, resolveFor } from "./file-tool-support.js"
import { fileReadTools } from "./files-read.js"
import { grantData, offerFolderGrant } from "./folder-grant.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { strField, writeToolMeta } from "./tool-kit.js"

const ABSENT_REVISION = "absent"
const MAX_MUTATION_FILE_BYTES = 8 * 1024 * 1024

const WriteParametersSchema = Schema.Struct({
  path: PathSchema,
  content: strField(
    "Complete UTF-8 file body, replacing existing content (up to 8,388,608 characters; empty allowed).",
    0,
    MAX_MUTATION_FILE_BYTES
  )
})

const EditParametersSchema = Schema.Struct({
  path: PathSchema,
  old_text: strField(
    "Exact non-empty text, up to 8,388,608 characters, that must occur once; add context if ambiguous.",
    1,
    MAX_MUTATION_FILE_BYTES
  ),
  new_text: strField(
    "Replacement text up to 8,388,608 characters; use an empty string to delete old_text.",
    0,
    MAX_MUTATION_FILE_BYTES
  )
})

const lineCount = (text: string): number =>
  text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)

const writesWithoutCard = (mode: ApprovalMode, cwd: SessionPathPolicy, target: string): boolean =>
  pathRuleFor(cwd, { lexical: target, real: target }, PERMISSION_PATH_ACCESS.change) ===
    PERMISSION_RULE_DECISION.allow ||
  (mode === APPROVAL_MODE.safe && insideLocalFolder(cwd, target))

const withFolderGrant = async (
  services: LocalPathServices,
  ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal },
  cwd: SessionPathPolicy,
  target: string,
  prompt: ServerApprovalPrompt
): Promise<ServerApprovalPrompt> => {
  if (insideLocalFolder(cwd, target)) return prompt
  const grant = await offerFolderGrant(services, ctx, [target])
  return grant === undefined ? prompt : { ...prompt, data: { ...prompt.data, ...grantData(grant) } }
}

const readMutationSource = async (
  target: string
): Promise<{ readonly content: string; readonly revision: string }> => {
  try {
    const info = await stat(target)
    if (!info.isFile()) throw toolRefusal(`${target} is not a file.`, "Not a file")
    if (info.size > MAX_MUTATION_FILE_BYTES) {
      throw toolRefusal(
        `The existing file is larger than ${formatBytes(MAX_MUTATION_FILE_BYTES)}, which file_edit cannot change. Use exec_command instead.`,
        "File too large"
      )
    }
    const bytes = await readFile(target)
    return { content: bytes.toString("utf8"), revision: sha256Hex(bytes) }
  } catch (cause) {
    if (isErrnoCode(cause, ERRNO.ENOENT)) return { content: "", revision: ABSENT_REVISION }
    throw cause
  }
}

const readWriteSource = async (
  target: string
): Promise<{ readonly content: string | undefined; readonly revision: string }> => {
  try {
    const bytes = await readFile(target)
    const content = bytes.length <= MAX_MUTATION_FILE_BYTES ? bytes.toString("utf8") : ""
    const text =
      bytes.length <= MAX_MUTATION_FILE_BYTES &&
      !bytes.includes(0) &&
      Buffer.from(content, "utf8").equals(bytes)
    return { content: text ? content : undefined, revision: sha256Hex(bytes) }
  } catch (cause) {
    if (isErrnoCode(cause, ERRNO.ENOENT)) return { content: "", revision: ABSENT_REVISION }
    throw cause
  }
}

const resolveUniqueEdit = (
  before: { readonly content: string; readonly revision: string },
  target: string,
  input: { readonly old_text: string; readonly new_text: string }
): string => {
  if (before.revision === ABSENT_REVISION)
    throw toolRefusal(`File not found: ${target}.`, "Not found")
  const matches = before.content.split(input.old_text).length - 1
  if (matches !== 1) {
    throw toolRefusal(
      matches === 0
        ? "The old_text block was not found. Read the file and retry with exact text."
        : `The old_text block matched ${matches} times. Include more context so it is unique.`,
      matches === 0 ? "Text not found" : "Ambiguous edit"
    )
  }
  return before.content.replace(input.old_text, () => input.new_text)
}

const approvalRevision = (
  ctx: { readonly approval?: { readonly data?: Readonly<Record<string, unknown>> } },
  target: string
): string | null => {
  const data = ctx.approval?.data
  if (data === undefined) return null
  if (data.path !== target || typeof data.expected_revision !== "string") {
    throw toolRefusal("The approved file target no longer matches this call.", "Approval mismatch")
  }
  return data.expected_revision
}

const fileReceipt = (
  ctx: { readonly run: ServerRunContext; readonly toolCallId: string },
  outcome: "applied" | "no_op",
  absolutePath: string,
  beforeVersion: string,
  afterVersion: string
) =>
  mutationReceiptHost({
    identity: { runId: ctx.run.runId, toolCallId: ctx.toolCallId },
    outcome,
    resource: { kind: "file_revision", absolutePath, beforeVersion, afterVersion }
  })

const appliedChange = (
  displayedPath: string,
  diff: ReturnType<typeof createBoundedDiff>,
  beforeRevision: string,
  afterRevision: string
) =>
  diff === undefined
    ? {}
    : {
        applied_change: {
          type: "file_edit",
          path: displayedPath,
          patch: diff.patch,
          truncated: diff.truncated,
          additions: diff.additions,
          deletions: diff.deletions,
          before_revision: beforeRevision,
          after_revision: afterRevision
        }
      }

const fsWriteMeta = (display_name: string, approval_preview: string, idempotent: boolean) =>
  writeToolMeta({
    display: [
      { fact: "card", value: "file_change" },
      { fact: "result", value: "applied_edit" }
    ],
    effect: "local_files",
    local_target: { arg: "path", kind: "file" },
    display_name,
    kind: "filesystem",
    approval_preview,
    source: "_filesystem",
    concurrency_group: "filesystem",
    destructive: false,
    default_approval: "ask",
    approval_bypass: true,
    idempotent
  })

const approvalHooks = <I extends { readonly path: string }>(
  services: LocalPathServices,
  options: { readonly allowMissing?: boolean },
  build: (cwd: LocalPathPolicy, target: string, input: I) => Promise<ServerApprovalPrompt>
) => ({
  approvalRequirement: async (
    input: I,
    ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }
  ): Promise<ServerApprovalPrompt | undefined> => {
    const cwd = await cwdFor(services, ctx)
    const target = await resolveFor(cwd, input.path, { ...options, mutation: true })
    return writesWithoutCard(ctx.run.approvalMode, cwd, target)
      ? undefined
      : withFolderGrant(services, ctx, cwd, target, await build(cwd, target, input))
  },
  approvalPrompt: async (
    input: I,
    ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }
  ): Promise<ServerApprovalPrompt> => {
    const cwd = await cwdFor(services, ctx)
    const target = await resolveFor(cwd, input.path, { ...options, mutation: true })
    return withFolderGrant(services, ctx, cwd, target, await build(cwd, target, input))
  }
})

export const fileWriteTools = (services: LocalPathServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "file_write",
    summary: "Creates or replaces a file.",
    discovery: "always_loaded",
    description: [
      "Create or fully replace one UTF-8 file atomically. It may need the user's approval.",
      "The reviewed revision must still match when approval resumes; read and retry after a conflict.",
      "Use file_edit for a localized change to an existing file.",
      "A missing parent folder is an error; create it first. Writing the content the file already has changes nothing."
    ].join(" "),
    parameters: Schema.toStandardSchemaV1(WriteParametersSchema),
    metadata: fsWriteMeta("Write File", "Create or replace a local file.", true),
    ...approvalHooks<typeof WriteParametersSchema.Type>(
      services,
      { allowMissing: true },
      async (cwd, target, input) => {
        try {
          const before = await readWriteSource(target)
          return {
            preview: `${before.revision === ABSENT_REVISION ? "Create" : "Replace"} ${displayFor(cwd, target)}`,
            diff:
              before.content === undefined || input.content.includes("\0")
                ? DIFF_UNAVAILABLE
                : boundedDiff(displayFor(cwd, target), before.content, input.content),
            data: { path: target, expected_revision: before.revision }
          }
        } catch (cause) {
          throw filesystemError(cause, "prepare a write to", target)
        }
      }
    ),
    execute: async (input, ctx) => {
      const cwd = await cwdFor(services, ctx)
      const target = await resolveFor(cwd, input.path, { allowMissing: true, mutation: true })
      try {
        const before = await readWriteSource(target)
        const expected = approvalRevision(ctx, target) ?? before.revision
        const current = before.revision
        if (current !== expected) throw new LocalRevisionConflict()
        const lines = lineCount(input.content)
        const displayedPath = displayFor(cwd, target)
        if (current === sha256Hex(input.content)) {
          return {
            result: `No changes to ${displayedPath}.`,
            preview: "No changes",
            data: {
              path: displayedPath,
              absolute_path: target,
              lines,
              bytes: Buffer.byteLength(input.content, "utf8"),
              revision: current
            },
            host: fileReceipt(ctx, "no_op", target, current, current)
          }
        }
        const appliedDiff =
          before.content === undefined || input.content.includes("\0")
            ? undefined
            : createBoundedDiff(displayedPath, before.content, input.content)
        const written = await atomicCompareAndSwap(target, input.content, expected)
        return {
          result: `Wrote ${displayedPath} (${countOf(lines, "line")}).`,
          preview: `Wrote ${countOf(lines, "line")}`,
          data: {
            path: displayedPath,
            absolute_path: target,
            lines,
            bytes: written.bytes,
            revision: written.revision,
            ...appliedChange(displayedPath, appliedDiff, current, written.revision)
          },
          host: fileReceipt(ctx, "applied", target, current, written.revision)
        }
      } catch (cause) {
        throw filesystemError(cause, "write", target)
      }
    }
  }),

  defineServerTool({
    name: "file_edit",
    summary: "Changes part of a file.",
    discovery: "always_loaded",
    description: [
      "Replace one exact, unique text block in an existing UTF-8 file. It may need the user's approval. Files over 8 MiB are refused.",
      "Call file_read first; if old_text is missing or ambiguous, retry with current text and more surrounding context.",
      "The reviewed revision must still match when approval resumes. Use file_write for creation or full replacement."
    ].join(" "),
    parameters: Schema.toStandardSchemaV1(EditParametersSchema),
    metadata: fsWriteMeta("Edit File", "Edit a local file.", false),
    ...approvalHooks<typeof EditParametersSchema.Type>(services, {}, async (cwd, target, input) => {
      try {
        const before = await readMutationSource(target)
        const after = resolveUniqueEdit(before, target, input)
        return {
          preview: `Edit ${displayFor(cwd, target)}`,
          diff: boundedDiff(displayFor(cwd, target), before.content, after),
          data: { path: target, expected_revision: before.revision }
        }
      } catch (cause) {
        throw filesystemError(cause, "prepare an edit to", target)
      }
    }),
    execute: async (input, ctx) => {
      const cwd = await cwdFor(services, ctx)
      const target = await resolveFor(cwd, input.path, { mutation: true })
      try {
        const before = await readMutationSource(target)
        const after = resolveUniqueEdit(before, target, input)
        const expected = approvalRevision(ctx, target) ?? before.revision
        const displayedPath = displayFor(cwd, target)
        if (after === before.content) {
          return {
            result: `No changes to ${displayedPath}.`,
            preview: "No changes",
            data: {
              path: displayedPath,
              absolute_path: target,
              bytes: Buffer.byteLength(before.content, "utf8"),
              revision: before.revision
            },
            host: fileReceipt(ctx, "no_op", target, before.revision, before.revision)
          }
        }
        const appliedDiff = createBoundedDiff(displayedPath, before.content, after)
        const written = await atomicCompareAndSwap(target, after, expected)
        return {
          result: `Edited ${displayedPath}.${appliedDiff === undefined ? ` ${DIFF_UNAVAILABLE}` : ""}`,
          preview: "File edited",
          data: {
            path: displayedPath,
            absolute_path: target,
            bytes: written.bytes,
            revision: written.revision,
            ...appliedChange(displayedPath, appliedDiff, before.revision, written.revision)
          },
          host: fileReceipt(ctx, "applied", target, before.revision, written.revision)
        }
      } catch (cause) {
        throw filesystemError(cause, "edit", target)
      }
    }
  })
]

export const fileTools = Effect.gen(function* () {
  const services = {
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    runs: yield* RunQueries,
    artifacts: yield* ConversationArtifacts,
    outputs: yield* ManagedOutputs,
    rules: yield* PermissionRules,
    dataDir: (yield* DataRoot).dir
  }
  return [...fileReadTools(services), ...fileWriteTools(services)]
})
