import {
  ambiguousArtifactWords,
  ARTIFACT_MATCH,
  findArtifact
} from "../artifacts/artifact-handle.js"
import type { ToolContext } from "@arden-hq/loop"
import { PERMISSION_PATH_ACCESS, PERMISSION_RULE_DECISION } from "@arden-hq/protocol/permissions"
import { formatBytes } from "@arden-hq/std/count"
import { sha256Hex } from "@arden-hq/std/hash"
import { expandHome, isWithin } from "@arden-hq/std/paths"
import { Effect, Option, Schema } from "effect"
import { realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path, { basename, join } from "node:path"

import { ConversationArtifactError } from "../artifacts/conversation-model.js"
import { ConversationArtifacts } from "../artifacts/conversation.js"
import {
  ManagedOutputs,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import { ACTOR, sharedResourceSessions } from "../execution/authority.js"
import { PRIVATE_FILE_VIOLATION, PrivateFileError, readRegularFile } from "../fs/private-store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { JsonObjectSchema, type JsonObject } from "../persistence/json.js"
import { managedObjectRefParts } from "../persistence/managed-output/descriptor.js"
import { isManagedObjectRef } from "../persistence/managed-output/object-store.js"
import { MANAGED_OBJECT_FORMAT } from "../persistence/managed-output/ref.js"
import { PermissionRules } from "../persistence/permissions/rules.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { sessionLineage } from "../persistence/sessions/lineage.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { DataRoot } from "../runtime/data-root.js"
import { neverRuleRefusal, pathRuleFor, type LocalPathServices } from "../storage/local-paths.js"
import { cwdFor, filesystemError } from "./file-tool-support.js"
import type { ServerRunContext } from "./run-context.js"
import {
  fileMediaType,
  safeAttachmentName,
  TRANSCRIPT_FILE,
  transcriptFiles,
  type TranscriptFile
} from "./shared-file-sources.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import { intField, opt, runEffect, runTool, strField } from "./tool-kit.js"

export interface SharedFileServices extends LocalPathServices {
  readonly artifacts: ConversationArtifacts["Service"]
  readonly outputs: ManagedOutputWriter
  readonly transcript: TranscriptQueries["Service"]
  readonly stateRoots: ReadonlyArray<string>
}
export type SharedFileContext = Pick<
  ToolContext<ServerRunContext>,
  "run" | "signal" | "toolCallId" | "approval"
>
export interface ResolvedFile {
  readonly filename: string
  readonly mimeType: string
  readonly bytes: Buffer
}

const SHARED_FILE_MAX_BYTES = 100 * 1024 * 1024
const SECRET_NAME =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx|keychain|keychain-db|gpg|asc)|credentials(?:\.json)?|.*\.env)$/iu

const UPLOAD_REFUSAL_TEXT = {
  arden_internal:
    "That file is part of Arden's own data, so Arden won't upload it. Only files Arden made for you can leave that folder.",
  hidden: "That file is hidden or sits in a hidden folder, so Arden won't upload it.",
  secret: "That file looks like a key or a credential, so Arden won't upload it.",
  missing: "That file doesn't exist.",
  not_a_file: "That path is a folder or a special file, not a file Arden can upload."
} as const
type UploadRefusal = keyof typeof UPLOAD_REFUSAL_TEXT

interface UploadRoots {
  readonly folders: ReadonlyArray<string>
  readonly artifacts: ReadonlyArray<string>
  readonly attachedPaths?: ReadonlyArray<string>
  readonly userUploadRoots?: ReadonlyArray<string>
  readonly stateRoots: ReadonlyArray<string>
  readonly home?: string
}

type UploadPathCheck =
  | {
      readonly kind: "allowed" | "outside"
      readonly path: string
      readonly name: string
      readonly size: number
    }
  | { readonly kind: "refused"; readonly reason: UploadRefusal }

const realRoots = async (roots: ReadonlyArray<string>): Promise<ReadonlyArray<string>> =>
  (await Promise.all(roots.map((root) => realpath(root).catch(() => undefined)))).filter(
    (root): root is string => root !== undefined
  )

const checkUploadPath = async (rawPath: string, roots: UploadRoots): Promise<UploadPathCheck> => {
  const expanded = expandHome(rawPath)
  const resolved =
    path.isAbsolute(expanded) || roots.folders[0] === undefined
      ? path.resolve(expanded)
      : path.resolve(roots.folders[0], expanded)
  const real = await realpath(resolved).catch(() => undefined)
  if (real === undefined) return { kind: "refused", reason: "missing" }
  const info = await stat(real)
  if (!info.isFile()) return { kind: "refused", reason: "not_a_file" }
  const target: UploadPathCheck = {
    kind: "allowed",
    path: real,
    name: basename(real),
    size: info.size
  }
  const explicitlyAttached = (await realRoots(roots.attachedPaths ?? [])).includes(real)
  const artifactRoot = (await realRoots(roots.artifacts)).find((root) => isWithin(root, real))
  const inState = (await realRoots(roots.stateRoots)).some((root) => isWithin(root, real))
  const inUploads = (await realRoots(roots.userUploadRoots ?? [])).some((root) =>
    isWithin(root, real)
  )
  const allowedAttachment = explicitlyAttached && (!inState || inUploads)
  if (!allowedAttachment && artifactRoot === undefined && inState) {
    return { kind: "refused", reason: "arden_internal" }
  }
  const root =
    artifactRoot ??
    (allowedAttachment ? path.dirname(real) : undefined) ??
    (await realRoots(roots.folders)).find((folder) => isWithin(folder, real))
  const checked =
    (allowedAttachment && !inUploads) || root === undefined ? real : path.relative(root, real)
  if (checked.split(path.sep).some((segment) => segment.startsWith("."))) {
    return { kind: "refused", reason: "hidden" }
  }
  if (SECRET_NAME.test(target.name)) return { kind: "refused", reason: "secret" }
  const home = roots.home ?? homedir()
  const keyStores = [
    join(home, "Library", "Keychains"),
    join(home, "Library", "Cookies"),
    "/Library/Keychains",
    "/etc",
    "/private/etc"
  ]
  if (
    (root === undefined || allowedAttachment) &&
    keyStores.some((store) => isWithin(store, real))
  ) {
    return { kind: "refused", reason: "secret" }
  }
  return root !== undefined ? target : { ...target, kind: "outside" }
}

const enforceSize = (size: number, maximum: number, name: string): void => {
  if (size > maximum)
    throw toolRefusal(
      `${name} exceeds the remaining file limit of ${formatBytes(maximum)}. Choose fewer or smaller files.`,
      "Files too large"
    )
}

const boundedFile = async (filePath: string, maxBytes: number): Promise<Buffer> => {
  try {
    return (await readRegularFile(filePath, maxBytes)).bytes
  } catch (cause) {
    if (cause instanceof PrivateFileError && cause.reason === PRIVATE_FILE_VIOLATION.tooLarge)
      enforceSize(maxBytes + 1, maxBytes, basename(filePath))
    throw filesystemError(cause, "read", filePath)
  }
}

export const FileRefSchema = Schema.Union([
  Schema.Struct({
    path: strField("A local file path, or a managed-output reference shown by a tool.", 1, 4_096)
  }),
  Schema.Struct({
    artifact_ref: strField(
      "File name returned by chat_files_list or a file-producing tool.",
      1,
      256
    )
  }),
  Schema.Struct({
    attachment: intField(
      "Image attachment number from chat_files_list, numbered through the full chat.",
      1,
      1_000
    )
  })
])
export type FileRef = typeof FileRefSchema.Type

const PreparedFields = {
  session_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  size: Schema.Natural,
  media_type: Schema.NonEmptyString,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  source: FileRefSchema
}
export const PREPARED_FILE = { snapshot: "snapshot", outside: "outside" } as const

export const PreparedFileSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(PREPARED_FILE.snapshot),
    artifact_ref: Schema.NonEmptyString,
    ...PreparedFields
  }),
  Schema.Struct({
    kind: Schema.Literal(PREPARED_FILE.outside),
    path: Schema.NonEmptyString,
    ...PreparedFields
  })
])
export type PreparedFile = typeof PreparedFileSchema.Type

const prepareFiles = async ({
  services,
  ctx,
  refs,
  key,
  maxBytes = SHARED_FILE_MAX_BYTES,
  allowOutside = false
}: {
  readonly services: SharedFileServices
  readonly ctx: SharedFileContext
  readonly refs: ReadonlyArray<FileRef>
  readonly key: string
  readonly maxBytes?: number
  readonly allowOutside?: boolean
}): Promise<ReadonlyArray<PreparedFile>> => {
  if (refs.length === 0) return []
  const owners = await fileOwnerSessions(services, ctx)
  const policy = await cwdFor(services, ctx)
  const roots: UploadRoots = {
    folders: policy.usableRoots,
    artifacts: await Promise.all(
      owners.map((owner) => runEffect(services.artifacts.rootPath(owner), ctx.signal))
    ),
    stateRoots: services.stateRoots,
    userUploadRoots: [join(services.dataDir, "uploads")],
    attachedPaths: (await transcriptFiles(services.transcript, owners, ctx.signal)).flatMap(
      (file) => (file.kind === TRANSCRIPT_FILE.path ? [file.path] : [])
    )
  }
  const prepared: PreparedFile[] = []
  let remaining = Math.min(maxBytes, SHARED_FILE_MAX_BYTES)
  for (const [index, ref] of refs.entries()) {
    ctx.signal.throwIfAborted()
    if ("artifact_ref" in ref) {
      const artifact = await ownedArtifact(services, ctx, owners, ref.artifact_ref)
      enforceSize(artifact.bytes.byteLength, remaining, artifact.manifest.filename)
      prepared.push({
        kind: "snapshot",
        artifact_ref: artifact.manifest.ref,
        session_id: artifact.owner,
        name: artifact.manifest.filename,
        size: artifact.bytes.byteLength,
        media_type: artifact.manifest.media_type,
        sha256: artifact.manifest.sha256,
        source: ref
      })
      remaining -= artifact.bytes.byteLength
      continue
    }
    const source = await sourceFile(services, ctx, owners, ref, remaining)
    const pushSnapshot = async (name: string, bytes: Buffer) => {
      prepared.push(
        await publishSnapshot({
          services,
          ctx,
          source: ref,
          key: `file-transfer:${key}:${index}`,
          name,
          bytes
        })
      )
      remaining -= bytes.byteLength
    }
    if (source.kind === TRANSCRIPT_FILE.path) {
      const check = await checkUploadPath(source.path, roots)
      if (check.kind === "refused")
        throw toolRefusal(UPLOAD_REFUSAL_TEXT[check.reason], "File unavailable")
      if (
        pathRuleFor(
          policy,
          { lexical: source.path, real: check.path },
          PERMISSION_PATH_ACCESS.read
        ) === PERMISSION_RULE_DECISION.never
      )
        throw neverRuleRefusal(check.path, PERMISSION_PATH_ACCESS.read)
      if (check.kind === "outside" && !allowOutside) {
        throw toolRefusal(
          `${check.name} is outside the folders a rule lets Arden use. Ask the user for a folder rule, or to attach the file in chat, then retry.`,
          "File access required"
        )
      }
      const bytes = await boundedFile(check.path, remaining)
      if (check.kind === "outside") {
        prepared.push({
          kind: "outside",
          path: check.path,
          session_id: ctx.run.sessionId,
          name: check.name,
          size: bytes.byteLength,
          media_type: fileMediaType(bytes, check.name),
          sha256: sha256Hex(bytes),
          source: ref
        })
        remaining -= bytes.byteLength
      } else {
        await pushSnapshot(check.name, bytes)
      }
      continue
    }
    enforceSize(source.bytes.byteLength, remaining, source.name)
    await pushSnapshot(source.name, source.bytes)
  }
  return prepared
}

const readPreparedFiles = async ({
  services,
  ctx,
  files,
  maxBytes = SHARED_FILE_MAX_BYTES
}: {
  readonly services: SharedFileServices
  readonly ctx: SharedFileContext
  readonly files: ReadonlyArray<PreparedFile>
  readonly maxBytes?: number
}): Promise<ReadonlyArray<ResolvedFile>> => {
  if (files.length === 0) return []
  const owners = await fileOwnerSessions(services, ctx)
  const result: ResolvedFile[] = []
  let remaining = Math.min(maxBytes, SHARED_FILE_MAX_BYTES)
  for (const file of files) {
    if (!owners.includes(file.session_id))
      throw toolRefusal("The approved file belongs to another chat.", "File access denied")
    enforceSize(file.size, remaining, file.name)
    if (file.kind === PREPARED_FILE.outside && ctx.approval === undefined) {
      throw toolRefusal(
        "This file can be uploaded only after its card is approved.",
        "File approval required"
      )
    }
    const bytes =
      file.kind === PREPARED_FILE.outside
        ? await boundedFile(file.path, remaining)
        : Buffer.from(
            (
              await runTool(
                services.artifacts.read(file.session_id, file.artifact_ref),
                ctx.signal,
                "Approved file unavailable"
              )
            ).bytes
          )
    if (bytes.byteLength !== file.size || sha256Hex(bytes) !== file.sha256) {
      throw toolRefusal(
        `${file.name} changed after approval. Nothing was uploaded; request a fresh approval.`,
        "File changed"
      )
    }
    result.push({ filename: file.name, mimeType: file.media_type, bytes })
    remaining -= bytes.byteLength
  }
  return result
}

const FilesApprovalSchema = Schema.Struct({
  version: Schema.Literal(1),
  key: Schema.NonEmptyString,
  refs: Schema.Array(FileRefSchema),
  files: Schema.Array(PreparedFileSchema),
  intent: opt(JsonObjectSchema)
})

export const preparedFilesApproval = ({
  key,
  refs,
  files,
  intent
}: {
  readonly key: string
  readonly refs: ReadonlyArray<FileRef>
  readonly files: ReadonlyArray<PreparedFile>
  readonly intent?: JsonObject
}): JsonObject => ({ version: 1, key, refs, files, ...(intent === undefined ? {} : { intent }) })

const filesForExecution = async ({
  services,
  ctx,
  refs,
  key,
  intent,
  maxBytes
}: {
  readonly services: SharedFileServices
  readonly ctx: SharedFileContext
  readonly refs: ReadonlyArray<FileRef>
  readonly key: string
  readonly intent?: JsonObject
  readonly maxBytes?: number
}): Promise<ReadonlyArray<ResolvedFile>> => {
  const cap = maxBytes === undefined ? {} : { maxBytes }
  if (ctx.approval === undefined) {
    return readPreparedFiles({
      services,
      ctx,
      files: await prepareFiles({ services, ctx, refs, key, ...cap }),
      ...cap
    })
  }
  const parsed = Schema.decodeUnknownOption(FilesApprovalSchema)(
    ctx.approval.data?.["shared_files"]
  )
  if (Option.isNone(parsed)) {
    if (refs.length === 0) return []
    throw toolRefusal(
      "The approval does not identify the files to send. Request a fresh approval.",
      "File approval changed"
    )
  }
  const approved = parsed.value
  if (
    approved.key !== key ||
    !Schema.toEquivalence(Schema.Array(FileRefSchema))(approved.refs, refs) ||
    (approved.intent === undefined) !== (intent === undefined) ||
    !Schema.toEquivalence(JsonObjectSchema)(approved.intent ?? {}, intent ?? {})
  ) {
    throw toolRefusal(
      "The files or destination changed after approval. Request a fresh approval.",
      "File approval changed"
    )
  }
  return readPreparedFiles({ services, ctx, files: approved.files, ...cap })
}

export const fileOwnerSessions = async (
  services: Pick<LocalPathServices, "sessions">,
  ctx: Pick<SharedFileContext, "run" | "signal">
): Promise<ReadonlyArray<string>> => {
  const lineage =
    ctx.run.authority.actor.kind === ACTOR.agent
      ? await runEffect(sessionLineage(services.sessions, ctx.run.sessionId), ctx.signal)
      : []
  const root = lineage.at(-1)?.sessionId
  return [
    ...new Set([
      ctx.run.sessionId,
      ...(root === undefined ? [] : [root]),
      ...sharedResourceSessions(ctx.run.authority, "agent_code").map(
        (resource) => resource.session_id
      )
    ])
  ]
}

const ownedArtifact = async (
  services: SharedFileServices,
  ctx: SharedFileContext,
  owners: ReadonlyArray<string>,
  given: string
) => {
  const named = await runEffect(findArtifact(services.artifacts, owners, given), ctx.signal)
  if (named.kind === ARTIFACT_MATCH.ambiguous)
    throw toolRefusal(ambiguousArtifactWords(given, named.handles), "File is ambiguous")
  if (named.kind === ARTIFACT_MATCH.missing)
    throw toolRefusal(
      "That file is not available in this chat or a granted shared chat.",
      "File unavailable"
    )
  const ref = named.manifest.ref
  try {
    return {
      ...(await runEffect(services.artifacts.read(named.session, ref), ctx.signal)),
      owner: named.session
    }
  } catch (cause) {
    if (!(cause instanceof ConversationArtifactError)) throw filesystemError(cause, "read", ref)
    if (cause.reason !== STORE_REASON.not_found) throw toolFailure(cause, "File unavailable")
    throw toolRefusal(
      "That file is not available in this chat or a granted shared chat.",
      "File unavailable"
    )
  }
}

const sourceFile = async (
  services: SharedFileServices,
  ctx: SharedFileContext,
  owners: ReadonlyArray<string>,
  ref: Exclude<FileRef, { readonly artifact_ref: string }>,
  maxBytes: number
): Promise<
  | Extract<TranscriptFile, { readonly kind: "path" }>
  | { readonly kind: "bytes"; readonly name: string; readonly bytes: Buffer }
> => {
  if ("attachment" in ref) {
    const file = (
      await transcriptFiles(services.transcript, [ctx.run.sessionId], ctx.signal)
    ).filter((entry) => entry.kind === TRANSCRIPT_FILE.image)[ref.attachment - 1]
    if (file?.kind !== TRANSCRIPT_FILE.image)
      throw toolRefusal(
        "There is no attached image with that number. Use chat_files_list to find its file reference.",
        "Attachment unavailable"
      )
    enforceSize(Math.floor((file.data.length * 3) / 4), maxBytes + 2, file.name)
    return { kind: "bytes", name: file.name, bytes: Buffer.from(file.data, "base64") }
  }
  const managedPath = isManagedObjectRef(ref.path)
    ? await services.outputs.resolve({ sessionId: ctx.run.sessionId, ref: ref.path })
    : undefined
  if (isManagedObjectRef(ref.path) && managedPath === undefined)
    throw toolRefusal(
      "That saved output is unavailable in this chat. Use the handle a tool result showed.",
      "Output unavailable"
    )
  const managed = managedPath === undefined ? undefined : managedObjectRefParts(managedPath)
  if (managedPath !== undefined && managed !== undefined) {
    const text = await services.outputs
      .read({ sessionId: ctx.run.sessionId, ref: managedPath })
      .catch((cause: unknown) => {
        throw filesystemError(cause, "read", ref.path)
      })
    return {
      kind: "bytes",
      name: `arden-output.${managed.format === MANAGED_OBJECT_FORMAT.json ? "json" : "txt"}`,
      bytes: Buffer.from(text, "utf8")
    }
  }
  return {
    kind: "path",
    path: ref.path,
    name: basename(ref.path),
    sessionId: owners[0] ?? ctx.run.sessionId,
    key: ref.path
  }
}

const publishSnapshot = async ({
  services,
  ctx,
  source,
  key,
  name,
  bytes,
  mediaType
}: {
  readonly services: SharedFileServices
  readonly ctx: SharedFileContext
  readonly source?: FileRef
  readonly key: string
  readonly name: string
  readonly bytes: Buffer
  readonly mediaType?: string
}): Promise<PreparedFile> => {
  enforceSize(bytes.byteLength, SHARED_FILE_MAX_BYTES, name)
  const filename = safeAttachmentName(name, "attachment")
  const manifest = await runTool(
    services.artifacts.createFile({
      sessionId: ctx.run.sessionId,
      producerRunId: ctx.run.runId,
      operationKey: key,
      source: { kind: "bytes", bytes, filename },
      title: filename,
      summary: "Reusable file",
      mediaType: mediaType ?? fileMediaType(bytes, name),
      role: "working"
    }),
    ctx.signal,
    "File could not be prepared"
  )
  return {
    kind: "snapshot",
    artifact_ref: manifest.ref,
    session_id: ctx.run.sessionId,
    name: manifest.filename,
    size: manifest.byte_length,
    media_type: manifest.media_type,
    sha256: manifest.sha256,
    source: source ?? { artifact_ref: manifest.ref }
  }
}

export interface SharedFileAccess {
  readonly prepare: (
    input: Omit<Parameters<typeof prepareFiles>[0], "services">
  ) => ReturnType<typeof prepareFiles>
  readonly read: (
    input: Omit<Parameters<typeof readPreparedFiles>[0], "services">
  ) => ReturnType<typeof readPreparedFiles>
  readonly forExecution: (
    input: Omit<Parameters<typeof filesForExecution>[0], "services">
  ) => ReturnType<typeof filesForExecution>
  readonly publish: (input: {
    readonly ctx: SharedFileContext
    readonly key: string
    readonly name: string
    readonly bytes: Buffer
    readonly mediaType?: string
  }) => Promise<PreparedFile>
}

export const createSharedFileAccess = (services: SharedFileServices): SharedFileAccess => ({
  prepare: (input) => prepareFiles({ services, ...input }),
  read: (input) => readPreparedFiles({ services, ...input }),
  forExecution: (input) => filesForExecution({ services, ...input }),
  publish: (input) => publishSnapshot({ services, ...input })
})

export const sharedFileServices = Effect.gen(function* () {
  const root = yield* DataRoot
  return {
    artifacts: yield* ConversationArtifacts,
    outputs: yield* ManagedOutputs,
    transcript: yield* TranscriptQueries,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    runs: yield* RunQueries,
    rules: yield* PermissionRules,
    dataDir: root.dir,
    stateRoots: [root.dir]
  } satisfies SharedFileServices
})
