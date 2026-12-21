import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence"
import { ToolExecutionError, type ChatMessage, type ToolContext } from "@arden-hq/loop"
import { answerBlockBodies } from "@arden-hq/protocol/chat"
import { VISUALIZATION_KIND } from "@arden-hq/protocol/visualizations"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { isWithin } from "@arden-hq/std/paths"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { publishNoReplace } from "@arden-hq/std/publish"
import { Effect, Predicate, Schema } from "effect"
import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"

import {
  ARTIFACT_SOURCE,
  ConversationArtifactError,
  type ConversationArtifact,
  type ConversationArtifactManifest
} from "../artifacts/conversation-model.js"
import {
  ambiguousArtifactWords,
  ARTIFACT_MATCH,
  artifactHandle,
  findArtifact
} from "../artifacts/artifact-handle.js"
import { ConversationArtifacts } from "../artifacts/conversation.js"
import { ManagedOutputs } from "../artifacts/managed-output/managed-output.js"
import { recordApplied } from "../execution/tool-effect.js"
import { AnswerBlockStore } from "../persistence/answer-blocks/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { managedObjectRefParts } from "../persistence/managed-output/descriptor.js"
import { isManagedObjectRef } from "../persistence/managed-output/object-store.js"
import { managedShortRef } from "../persistence/managed-output/ref.js"
import { answerMessageTextAt, answerMessagesNewestFirst } from "../context/answer-blocks.js"
import { PermissionRules } from "../persistence/permissions/rules.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { sessionLineage } from "../persistence/sessions/lineage.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { mutationReceiptHost } from "../persistence/tools/mutation-receipt.js"
import { DataRoot } from "../runtime/data-root.js"
import { displayLocalPath } from "../storage/local-directory.js"
import {
  policyPathOptions,
  resolveLocalPath,
  sessionPathPolicy,
  type LocalPathServices
} from "../storage/local-paths.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerApprovalPrompt, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import {
  fileMediaTypeForName,
  TRANSCRIPT_FILE,
  transcriptFiles,
  type TranscriptFile
} from "./shared-file-sources.js"
import {
  createSharedFileAccess,
  fileOwnerSessions,
  PREPARED_FILE,
  sharedFileServices,
  type SharedFileServices
} from "./shared-files.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalCard,
  defaultInt,
  optDesc,
  optInt,
  optStr,
  params,
  readToolMeta,
  runEffect,
  runTool,
  strField,
  writeToolMeta
} from "./tool-kit.js"

const ARTIFACT_REF = /^(?:viz|file)-[a-f0-9]{32}$/

interface ArtifactServices extends LocalPathServices {
  readonly artifacts: ConversationArtifacts["Service"]
  readonly outputs: ManagedOutputs["Service"]
}

const versionedFileReceipt = (
  resourceRef: string,
  beforeVersion: string,
  afterVersion: string,
  title: string
) => ({
  kind: "versioned_resource" as const,
  resourceRef,
  beforeVersion,
  afterVersion,
  domain: "file" as const,
  title
})

const treeRootOf = async (
  sessions: SessionQueries["Service"],
  sessionId: string,
  signal: AbortSignal
): Promise<string> => {
  const root = (await runEffect(sessionLineage(sessions, sessionId), signal)).at(-1)?.sessionId
  if (root === undefined) {
    throw toolFault("The artifact owner could not be resolved", "Artifact owner unavailable")
  }
  return root
}

type DeleteItem =
  | {
      readonly kind: "artifact"
      readonly session: string
      readonly manifest: ConversationArtifactManifest
      readonly path: string
      readonly madeHere: boolean
    }
  | {
      readonly kind: "output"
      readonly ref: string
      readonly handle: string
      readonly digest: string
      readonly bytes: number | undefined
    }

const artifactRefIn = (given: string, root: string): string | undefined => {
  if (!isAbsolute(given) || !isWithin(root, given)) return undefined
  const ref = relative(root, given).split(sep)[0]
  return ref === undefined || !ARTIFACT_REF.test(ref) ? undefined : ref
}

const itemName = (item: DeleteItem): string =>
  item.kind === "artifact" ? item.manifest.title : "Saved full output"

const deleteCard = (items: ReadonlyArray<DeleteItem>): ServerApprovalPrompt =>
  approvalCard({
    preview:
      items.length === 1 && items[0] !== undefined
        ? `Delete ${itemName(items[0])}`
        : `Delete ${items.length} files`,
    title: items.length === 1 ? "Delete this saved file?" : "Delete these saved files?",
    body: {
      label: "Files",
      text: items
        .map((item) => {
          if (item.kind === "output") {
            const size = item.bytes === undefined ? "not stored" : formatBytes(item.bytes)
            return `${itemName(item)} (${size}, ${item.digest.slice(0, 8)})`
          }
          const facts = `${formatBytes(item.manifest.byte_length)}, ${item.manifest.sha256.slice(0, 8)}`
          return `${itemName(item)} (${facts}${item.madeHere ? "" : ", not saved by this chat"})`
        })
        .join("\n")
    },
    approve_label: "Delete"
  })

const publishArtifact = async (input: {
  readonly target: string
  readonly bytes: Uint8Array
  readonly sha256: string
}): Promise<"applied" | "no_op"> => {
  try {
    if (await publishNoReplace(input.target, input.bytes)) return "applied"
    const existing = await open(
      input.target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      const status = await existing.stat()
      if (
        status.isFile() &&
        status.size === input.bytes.byteLength &&
        sha256Hex(await existing.readFile()) === input.sha256
      )
        return "no_op"
    } finally {
      await existing.close()
    }
    throw toolRefusal(
      "Export destination already contains different content. Choose another filename.",
      "File already exists"
    )
  } catch (cause) {
    if (cause instanceof ToolExecutionError) throw cause
    throw toolFault(`Could not export artifact to ${input.target}`, "Export failed")
  }
}

const makeArtifactTools = (services: ArtifactServices): ReadonlyArray<ServerTool> => {
  const policyOf = (ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }) =>
    sessionPathPolicy(services, {
      sessionId: ctx.run.sessionId,
      runId: ctx.run.runId,
      signal: ctx.signal
    })

  const prepareExport = async (
    input: { readonly artifact_ref: string; readonly path: string },
    ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }
  ) => {
    const policy = await policyOf(ctx)
    const target = await resolveLocalPath(input.path, policy.cwd, {
      allowMissing: true,
      mutation: true,
      ...(await policyPathOptions(policy))
    })
    const owners = await fileOwnerSessions(services, ctx)
    const named = await runEffect(
      findArtifact(services.artifacts, owners, input.artifact_ref),
      ctx.signal
    )
    if (named.kind === ARTIFACT_MATCH.ambiguous)
      throw toolRefusal(
        ambiguousArtifactWords(input.artifact_ref, named.handles),
        "Artifact is ambiguous"
      )
    if (named.kind === ARTIFACT_MATCH.missing)
      throw toolRefusal(
        "The artifact is not available in this Chat or a granted shared Session",
        "Artifact unavailable"
      )
    let artifact: ConversationArtifact
    try {
      artifact = await runEffect(
        services.artifacts.read(named.session, named.manifest.ref),
        ctx.signal
      )
    } catch (cause) {
      if (!(cause instanceof ConversationArtifactError))
        throw toolRefusal("The artifact could not be read", "Artifact unavailable")
      if (cause.reason !== STORE_REASON.not_found) throw toolFailure(cause, "Artifact unavailable")
      throw toolRefusal(cause.message, "Artifact unavailable")
    }
    return { target, artifact, displayPath: displayLocalPath(target, policy.cwd) }
  }

  const madeByThisTree = async (
    manifest: ConversationArtifactManifest,
    treeRoot: string,
    ctx: ToolContext<ServerRunContext>
  ): Promise<boolean> => {
    if (manifest.producer_run_id === undefined) return false
    const run = await runEffect(services.runs.get(manifest.producer_run_id), ctx.signal)
    if (run === null) return false
    const producer = await runEffect(
      sessionLineage(services.sessions, run.sessionId).pipe(Effect.catch(() => Effect.succeed([]))),
      ctx.signal
    )
    if (producer.at(-1)?.sessionId !== treeRoot) return false
    const automation = ctx.run.authority.owns.automation_id
    if (automation === null) return true
    const made = await runEffect(services.runs.authority(manifest.producer_run_id), ctx.signal)
    return made?.owns.automation_id === automation
  }

  const resolveDelete = async (
    input: { readonly refs: ReadonlyArray<string> },
    ctx: ToolContext<ServerRunContext>
  ): Promise<ReadonlyArray<DeleteItem>> => {
    const treeRoot = await treeRootOf(services.sessions, ctx.run.sessionId, ctx.signal)
    const folders = await Promise.all(
      [...new Set([ctx.run.sessionId, treeRoot])].map(async (session) => ({
        session,
        root: await runEffect(services.artifacts.rootPath(session), ctx.signal)
      }))
    )
    const items: Array<DeleteItem> = []
    for (const asked of new Set(input.refs)) {
      if (isManagedObjectRef(asked)) {
        const given = await services.outputs.resolve({ sessionId: ctx.run.sessionId, ref: asked })
        const parts = given === undefined ? undefined : managedObjectRefParts(given)
        if (given === undefined || parts === undefined)
          throw toolRefusal(`${asked} is not one of this chat's saved outputs.`, "Unknown output")
        if (parts.owner !== sha256Hex(ctx.run.sessionId))
          throw toolRefusal(`${asked} belongs to another chat.`, "Not this chat's output")
        items.push({
          kind: "output",
          ref: given,
          handle: managedShortRef(parts),
          digest: parts.digest,
          bytes: await services.outputs.size({ sessionId: ctx.run.sessionId, ref: given })
        })
        continue
      }
      const given = asked
      const named = await runEffect(
        findArtifact(
          services.artifacts,
          folders.map((folder) => folder.session),
          given
        ),
        ctx.signal
      )
      if (named.kind === ARTIFACT_MATCH.ambiguous)
        throw toolRefusal(ambiguousArtifactWords(given, named.handles), "Artifact is ambiguous")
      const cited = named.kind === ARTIFACT_MATCH.found ? named : undefined
      const candidates = folders.flatMap((folder) => {
        if (cited !== undefined)
          return cited.session === folder.session ? [{ ...folder, ref: cited.manifest.ref }] : []
        const ref = artifactRefIn(given, folder.root)
        return ref === undefined ? [] : [{ ...folder, ref }]
      })
      if (candidates.length === 0)
        throw toolRefusal(
          `${given} is not one of this chat's artifacts. Only files Arden saved in this chat can be deleted here.`,
          "Not this chat's artifact"
        )
      let found: DeleteItem | undefined
      for (const candidate of candidates) {
        const manifest = await runEffect(
          services.artifacts
            .manifest(candidate.session, candidate.ref)
            .pipe(
              Effect.catch((error) =>
                error.reason === STORE_REASON.not_found
                  ? Effect.succeed(undefined)
                  : Effect.fail(toolFailure(error, "Artifact unavailable"))
              )
            ),
          ctx.signal
        )
        if (manifest !== undefined) {
          found = {
            kind: "artifact",
            session: candidate.session,
            manifest,
            path: join(candidate.root, candidate.ref, manifest.filename),
            madeHere: await madeByThisTree(manifest, treeRoot, ctx)
          }
          break
        }
      }
      if (found === undefined)
        throw toolRefusal(
          "No such artifact in this chat; it may already be deleted.",
          "Artifact not found"
        )
      items.push(found)
    }
    return items
  }

  return [
    defineServerTool({
      name: "artifact_export",
      summary: "Copies a file Arden saved into a file on your Mac.",
      discovery: { group: "output" },
      description: [
        "Copy a saved task artifact into a local file. This is how you read an artifact: export it, then read it via arden.files.read inside code_mode.",
        "Takes a file name from artifact_save, browser_screenshot, exec_command or chat_files_list; never transcribe artifact bytes into a message.",
        "Relative paths use the current Local folder. Create the parent folder first. An existing file with the same content succeeds unchanged; different content is never overwritten, so choose another filename.",
        "May need the user's approval. Returns the absolute path, media type, and byte length."
      ].join(" "),
      parameters: params({
        artifact_ref: strField(
          "The file's name from this task, as returned by artifact_save, browser_screenshot, exec_command or chat_files_list.",
          1,
          300
        ),
        path: strField(
          "Destination file, including its extension. Relative paths use the current Local folder. The parent folder must exist. Existing different content is never overwritten.",
          1,
          8_000
        )
      }),
      metadata: writeToolMeta({
        effect: "local_files",
        display_name: "Export artifact",
        kind: "filesystem",
        approval_preview: "Copy a saved artifact into a local file.",
        source: "_filesystem",
        concurrency_group: "filesystem",
        destructive: false,
        default_approval: "ask",
        idempotent: true,
        background: true
      }),
      approvalPrompt: async (input, ctx) => {
        const { target, artifact, displayPath } = await prepareExport(input, ctx)
        return {
          preview: `Export ${artifact.manifest.media_type} to ${displayPath} (${artifact.bytes.byteLength} bytes)`,
          data: { path: target, artifact_ref: input.artifact_ref, sha256: artifact.manifest.sha256 }
        }
      },
      execute: async (input, ctx) => {
        const { target, artifact, displayPath } = await prepareExport(input, ctx)
        const approved = ctx.approval?.data
        if (
          approved !== undefined &&
          (approved.path !== target ||
            approved.artifact_ref !== input.artifact_ref ||
            approved.sha256 !== artifact.manifest.sha256)
        ) {
          throw toolRefusal("The approved artifact or export target changed", "Approval mismatch")
        }
        const outcome = await publishArtifact({
          target,
          bytes: artifact.bytes,
          sha256: artifact.manifest.sha256
        })
        return {
          result: `Exported ${artifactHandle(artifact.manifest)} to ${target} (${artifact.bytes.byteLength} bytes).`,
          preview: outcome === "no_op" ? "Already exported" : `Exported ${displayPath}`,
          data: {
            artifact_ref: input.artifact_ref,
            path: displayPath,
            absolute_path: target,
            media_type: artifact.manifest.media_type,
            byte_length: artifact.bytes.byteLength,
            sha256: artifact.manifest.sha256,
            ...(artifact.manifest.capture === undefined
              ? {}
              : { capture: artifact.manifest.capture })
          },
          host: mutationReceiptHost({
            identity: { runId: ctx.run.runId, toolCallId: ctx.toolCallId },
            outcome,
            resource: {
              kind: "file_revision",
              absolutePath: target,
              beforeVersion: outcome === "no_op" ? artifact.manifest.sha256 : "absent",
              afterVersion: artifact.manifest.sha256
            }
          })
        }
      }
    }),

    defineServerTool({
      name: "artifact_save",
      summary: "Keeps a file Arden made in this chat's saved files.",
      discovery: { group: "output" },
      description: [
        "Save a generated file as a durable task artifact and return its path.",
        "Use this for substantial JSON, CSV, reports, and other reusable outputs instead of placing their contents in agent messages.",
        "Prefer an existing path; research agents without file-write access may provide UTF-8 content and a filename directly.",
        "Send other agents only a short summary plus the returned path and file name.",
        "The root task owns the artifact; child agents and workflow nodes share it. A stable operation_key makes retries idempotent."
      ].join(" "),
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({
          path: optStr(
            "Existing file to save. Relative paths use the current Local folder.",
            1,
            8_000
          ),
          content: optStr(
            "Generated UTF-8 text when no source file exists. Use path for larger or binary artifacts.",
            0,
            8 * 1024 * 1024
          ),
          filename: optDesc(
            Schema.String.check(
              Schema.isMinLength(1),
              Schema.isMaxLength(255),
              Schema.isPattern(/^[^/\\]+$/)
            ),
            "Filename, including extension, required with content and omitted with path."
          ),
          operation_key: strField(
            "Stable producer operation name. Reuse it only when replaying the same logical output.",
            1,
            500
          ),
          title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({
            description: "Short human-readable artifact title."
          }),
          summary: Schema.Trimmed.check(Schema.isMaxLength(500))
            .annotate({ description: "Optional concise description of the artifact." })
            .pipe(Schema.withDecodingDefault(Effect.succeed("")))
        }).check(
          Schema.makeFilter((input) => {
            if ((input.path === undefined) === (input.content === undefined)) {
              return { path: [], issue: "provide exactly one of path or content" }
            }
            if (input.content !== undefined && input.filename === undefined) {
              return { path: ["filename"], issue: "is required with content" }
            }
            if (input.path !== undefined && input.filename !== undefined) {
              return { path: ["filename"], issue: "must be omitted with path" }
            }
          })
        )
      ),
      metadata: writeToolMeta({
        display: [{ fact: "result", value: "saved_artifact" }],
        effect: "arden_db",
        scopes: ["agent_research"],
        display_name: "Save artifact",
        kind: "filesystem",
        approval_preview: "Save a generated file as a task artifact.",
        source: "_filesystem",
        concurrency_group: "conversation_artifacts",
        destructive: false,
        default_approval: "approve",
        idempotent: true,
        background: true
      }),
      execute: async (input, ctx, effects) => {
        const policy = await policyOf(ctx)
        const source =
          input.path === undefined
            ? {
                kind: "bytes" as const,
                bytes: Buffer.from(input.content ?? "", "utf8"),
                filename: input.filename ?? "artifact.txt"
              }
            : {
                kind: "path" as const,
                path: await resolveLocalPath(
                  input.path,
                  policy.cwd,
                  await policyPathOptions(policy)
                )
              }
        const ownerSessionId = await treeRootOf(services.sessions, ctx.run.sessionId, ctx.signal)
        const manifest = await applyTool(
          effects,
          services.artifacts.createFile({
            sessionId: ownerSessionId,
            producerRunId: ctx.run.runId,
            operationKey: input.operation_key,
            source,
            title: input.title,
            summary: input.summary,
            mediaType: fileMediaTypeForName(
              source.kind === ARTIFACT_SOURCE.path ? source.path : source.filename
            ),
            role: "output"
          }),
          ctx.signal,
          "Artifact could not be saved"
        )
        const artifactPath = await runEffect(
          services.artifacts.path(ownerSessionId, manifest.ref),
          ctx.signal
        )
        return {
          result: `Saved ${artifactHandle(manifest)}. Refer to ${artifactPath}; do not copy its contents into messages.`,
          preview: `Saved ${manifest.title}`,
          data: {
            artifact_ref: manifest.ref,
            path: artifactPath,
            producer_run_id: ctx.run.runId,
            operation_key: input.operation_key,
            sha256: manifest.sha256,
            byte_length: manifest.byte_length,
            media_type: manifest.media_type
          },
          host: appliedReceipt(
            ctx,
            versionedFileReceipt(
              `output:${manifest.ref}`,
              "absent",
              manifest.sha256,
              manifest.title
            )
          )
        }
      }
    }),

    defineServerTool({
      name: "artifact_delete",
      summary: "Deletes a file Arden saved in a chat.",
      discovery: { group: "output" },
      description: [
        "Delete files Arden saved in this chat: artifacts (artifact_save, screenshots, command output) and saved full outputs.",
        "Use it when such a file should not be kept; exec_command cannot remove Arden's own storage.",
        "A file this chat or its agents saved is deleted at once; in an Automation's run, only files that Automation's runs saved are.",
        "Anything else in the chat's storage asks the person first. Other chats' files, settings and Arden's database are never reachable."
      ].join(" "),
      parameters: params({
        refs: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)))
          .check(Schema.isMinLength(1), Schema.isMaxLength(20))
          .annotate({
            description:
              "What to delete: the file name or path artifact_save, browser_screenshot or exec_command returned, or an arden:managed-output/ reference from this chat."
          })
      }),
      metadata: writeToolMeta({
        effect: "arden_db",
        scopes: ["agent_research"],
        display_name: "Delete artifact",
        kind: "filesystem",
        approval_preview: "Delete files Arden saved in this chat.",
        source: "_filesystem",
        concurrency_group: "conversation_artifacts",
        destructive: true,
        default_approval: "approve",
        approval_bypass: true
      }),
      approvalPrompt: async (input, ctx) => deleteCard(await resolveDelete(input, ctx)),
      approvalRequirement: async (input, ctx) => {
        const items = await resolveDelete(input, ctx)
        return items.some((item) => item.kind === "artifact" && !item.madeHere)
          ? deleteCard(items)
          : undefined
      },
      execute: async (input, ctx, effects) => {
        const items = await resolveDelete(input, ctx)
        const deleted: Array<DeleteItem> = []
        const missing: Array<string> = []
        const leftOnDisk: Array<string> = []
        let failure: unknown
        for (const item of items) {
          try {
            if (item.kind === "artifact") {
              const removed = await recordApplied(
                effects,
                runEffect(services.artifacts.removeArtifact(item.session, item.manifest.ref))
              )
              deleted.push(item)
              if (!removed.bytesRemoved) leftOnDisk.push(item.manifest.title)
              continue
            }
            const removed = await services.outputs.removeFromSession({
              sessionId: ctx.run.sessionId,
              ref: item.ref
            })
            if (removed) {
              effects.applied()
              deleted.push(item)
            } else missing.push(item.handle)
          } catch (cause) {
            if (
              item.kind === "artifact" &&
              Predicate.hasProperty(cause, "reason") &&
              cause.reason === STORE_REASON.not_found
            ) {
              missing.push(artifactHandle(item.manifest))
              continue
            }
            failure = cause
            break
          }
        }
        if (deleted.length === 0) {
          if (failure !== undefined)
            throw failure instanceof ToolExecutionError
              ? failure
              : toolFault(errorMessage(failure), "Artifact could not be deleted")
          effects.unchanged()
          return {
            result: "Nothing was deleted: none of these is stored in this chat any more.",
            preview: "Nothing to delete",
            data: { deleted: [], missing }
          }
        }
        const deletedNames = deleted.map(itemName)
        const notes = [
          missing.length === 0 ? undefined : `Not stored: ${missing.join(", ")}.`,
          leftOnDisk.length === 0
            ? undefined
            : `The bytes of ${leftOnDisk.join(", ")} could not be removed yet; they are out of the chat and go at the next delete or listing.`,
          failure === undefined ? undefined : `Stopped before the rest: ${errorMessage(failure)}`
        ].filter((note) => note !== undefined)
        return {
          result: [`Deleted ${deletedNames.join(", ")}.`, ...notes].join(" "),
          preview:
            deleted.length === 1 ? `Deleted ${deletedNames[0]}` : `Deleted ${deleted.length} files`,
          data: {
            deleted: deleted.map((item) =>
              item.kind === "artifact"
                ? { ref: item.manifest.ref, title: item.manifest.title, path: item.path }
                : { ref: item.ref, title: itemName(item) }
            ),
            missing,
            bytes_left: leftOnDisk
          },
          host: appliedReceipt(
            ctx,
            deleted.map((item) =>
              item.kind === "artifact"
                ? versionedFileReceipt(
                    `output:${item.manifest.ref}`,
                    item.manifest.sha256,
                    "absent",
                    item.manifest.title
                  )
                : versionedFileReceipt(item.ref, item.digest, "absent", itemName(item))
            )
          )
        }
      }
    })
  ]
}

export const artifactTools = Effect.gen(function* () {
  return makeArtifactTools({
    artifacts: yield* ConversationArtifacts,
    outputs: yield* ManagedOutputs,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    runs: yield* RunQueries,
    rules: yield* PermissionRules,
    dataDir: (yield* DataRoot).dir
  })
})

const ANSWER_MAX_READ_CHARS = 64 * 1024

export const findAnswer = (
  messages: ReadonlyArray<ChatMessage>,
  answer: number,
  toolCallId?: string
): ChatMessage | undefined => {
  const beforeCall =
    toolCallId === undefined
      ? messages
      : (() => {
          let boundary = messages.findLastIndex(
            (message) =>
              message.role === ROLE.assistant &&
              message.tool_calls?.some((call) => call.id === toolCallId) === true
          )
          if (boundary === -1) return messages
          while (boundary > 0 && messages[boundary - 1]?.role === ROLE.assistant) boundary -= 1
          return messages.slice(0, boundary)
        })()
  return answerMessagesNewestFirst(beforeCall)[answer - 1]
}

const answerBlockNotFound = (message: string) => toolRefusal(message, "No block")

export const answerBlockTools = Effect.gen(function* () {
  const savedStore = yield* AnswerBlockStore
  return [
    defineServerTool({
      name: "answer_block_read",
      summary: "Reads an earlier interactive block in this chat and what you set on it.",
      discovery: { group: "output" },
      description:
        "Read the full source of an earlier interactive block in this chat, and the values the person set on it, to change or reuse it.",
      parameters: params({
        answer: optInt(
          "Which answer, counting back from the latest one that has an interactive block: 1 is the latest, 2 the one before it. Defaults to 1.",
          1
        ),
        block: optInt("Which block of that message, from 1. Omit for all of them.", 1)
      }),
      metadata: readToolMeta({
        background: true,
        display_name: "Read Interactive Block",
        approval_preview: "Read an earlier interactive block in this chat.",
        source: "_sessions",
        permissions: ["session"]
      }),
      execute: async (input, ctx) => {
        const { sessionId } = ctx.run
        const record = findAnswer(ctx.messages, input.answer ?? 1, ctx.toolCallId)
        if (record === undefined)
          throw answerBlockNotFound(
            input.answer === undefined || input.answer === 1
              ? "No recent answer in this chat has an interactive block."
              : `No answer ${input.answer} with an interactive block in this chat.`
          )
        const recordIndex = ctx.messages.indexOf(record)
        const bodies = answerBlockBodies(
          recordIndex === -1 ? "" : answerMessageTextAt(ctx.messages, recordIndex)
        )
        if (bodies.length === 0) throw answerBlockNotFound("That message has no interactive block.")
        const wanted =
          input.block === undefined
            ? bodies.map((body, index) => ({ body, number: index + 1 }))
            : bodies.flatMap((body, index) =>
                index + 1 === input.block ? [{ body, number: index + 1 }] : []
              )
        if (wanted.length === 0)
          throw answerBlockNotFound(`That message has ${countOf(bodies.length, "block")}.`)
        const saved =
          record.message_id === undefined
            ? new Map<number, never>()
            : await runEffect(savedStore.forMessage(sessionId, record.message_id), ctx.signal)
        let total = 0
        const shown = wanted.filter(({ body }, index) => {
          total += body.length
          return index === 0 || total <= ANSWER_MAX_READ_CHARS
        })
        const sections = shown.map(({ body, number }) => {
          const values = saved.get(number - 1)
          return [
            `Block ${number} of answer ${input.answer ?? 1}:`,
            `\`\`\`${ANSWER_UI_FENCE}\n${body}\n\`\`\``,
            values === undefined
              ? "The person has not changed its controls."
              : `Values the person set: ${JSON.stringify(values)}`
          ].join("\n")
        })
        const rest = wanted.length - shown.length
        return {
          result: [
            ...sections,
            ...(rest > 0 ? [`${countOf(rest, "more block")}; read each by its block number.`] : [])
          ].join("\n\n"),
          preview: `${countOf(shown.length, "block")}`
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})

type ListedFile = {
  readonly name: string
  readonly size?: number
  readonly media_type?: string
  readonly artifact_ref?: string
  readonly path?: string
  readonly attachment?: number
  readonly sha256?: string
}

const makeChatFilesListTool = (services: SharedFileServices): ServerTool => {
  const files = createSharedFileAccess(services)
  return defineServerTool({
    name: "chat_files_list",
    summary: "Lists this chat's reusable files and screenshots.",
    discovery: { group: "output" },
    description:
      "List this chat's attached screenshots, attached file paths, and reusable generated or downloaded files. Returns metadata and stable file names that email, Drive, and browser upload tools accept. Uses the complete chat history, including attachments older than the current model context. Does not download content from Gmail or Drive; use their attachment metadata and download tools first. HTML visualizations are not listed. An attached screenshot is saved to this chat's files the first time it is listed, so it gets a file name. When next_offset is not null, pass it as offset for the next page.",
    parameters: params({
      offset: defaultInt("Files to skip, for the next page. Defaults to 0.", 0, { min: 0 }),
      limit: defaultInt("Most files to return, 1 to 100. Defaults to 50.", 50, {
        min: 1,
        max: 100
      })
    }),
    metadata: readToolMeta({
      display_name: "List chat files",
      kind: "filesystem",
      approval_preview: "List files available in this chat.",
      source: "_filesystem"
    }),
    execute: async (input, ctx) => {
      const owners = await fileOwnerSessions(services, ctx)
      const attached = await transcriptFiles(services.transcript, [ctx.run.sessionId], ctx.signal)
      const entries: Array<
        | { readonly kind: "attached"; readonly source: TranscriptFile }
        | { readonly kind: "artifact"; readonly file: ListedFile }
      > = attached.map((source) => ({ kind: "attached", source }))
      const attachmentKeys = new Set(attached.map((file) => file.key))
      const seen = new Set<string>()
      for (const owner of owners) {
        const artifacts = await runTool(
          services.artifacts.list(owner),
          ctx.signal,
          "Chat files could not be listed"
        )
        for (const a of artifacts) {
          if (seen.has(a.ref) || a.kind === VISUALIZATION_KIND.html) continue
          seen.add(a.ref)
          if (owner === ctx.run.sessionId && attachmentKeys.has(a.operation_key ?? "")) continue
          entries.push({
            kind: "artifact",
            file: {
              name: a.filename,
              size: a.byte_length,
              media_type: a.media_type,
              artifact_ref: a.ref,
              sha256: a.sha256
            }
          })
        }
      }
      const page: ListedFile[] = []
      for (const entry of entries.slice(input.offset, input.offset + input.limit)) {
        if (entry.kind === "artifact") {
          page.push(entry.file)
          continue
        }
        const { source } = entry
        if (source.kind === TRANSCRIPT_FILE.path) {
          page.push({ name: source.name, path: source.path })
          continue
        }
        const file = await files.publish({
          ctx,
          key: source.key,
          name: source.name,
          bytes: Buffer.from(source.data, "base64"),
          mediaType: source.mediaType
        })
        if (file.kind === PREPARED_FILE.snapshot)
          page.push({
            name: file.name,
            size: file.size,
            media_type: file.media_type,
            artifact_ref: file.artifact_ref,
            attachment: source.number,
            sha256: file.sha256
          })
      }
      const next = input.offset + page.length < entries.length ? input.offset + page.length : null
      return {
        result:
          page.length === 0
            ? "No files are available in this chat."
            : page
                .map(
                  (file) =>
                    `${file.name}${file.size === undefined ? "" : ` (${formatBytes(file.size)})`}: ${file.artifact_ref === undefined ? file.path : artifactHandle({ filename: file.name, ref: file.artifact_ref })}`
                )
                .join("\n"),
        preview: `${page.length} chat files`,
        data: { files: page, next_offset: next }
      }
    }
  })
}

export const chatFilesTools = Effect.gen(function* () {
  return [makeChatFilesListTool(yield* sharedFileServices)]
})
