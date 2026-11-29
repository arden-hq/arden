import { PauseRequested, type ToolContext } from "@arden-hq/loop"
import { formatBytes } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"

import { GOOGLE_DIAGNOSTIC } from "../google/errors.js"
import {
  DRIVE_UPLOAD_STATUS,
  type DriveUploadKey,
  type DriveUploadReservation,
  type DriveUploadStore
} from "../persistence/drive-uploads/store.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { accountEmail, optStr, strField, type GoogleToolConnections } from "./google-accounts.js"
import {
  DRIVE_API,
  DRIVE_FILE_METADATA_FIELDS,
  DriveFileRefSchema,
  GOOGLE_MIME,
  decodeDriveFileMetadata,
  parseFileRef,
  readDriveFileMetadata,
  type DriveFileMetadata
} from "./google-drive-support.js"
import {
  decodeGoogle,
  googleToolFailure,
  googleWriteMeta,
  jsonInit,
  makeGoogleClient,
  optS,
  urlWith
} from "./google-request.js"
import { defineGoogleTool, type GoogleGrantDescription } from "./google-tool-grant.js"
import type { ServerRunContext } from "./run-context.js"
import {
  FileRefSchema,
  PREPARED_FILE,
  PreparedFileSchema,
  preparedFilesApproval,
  type PreparedFile,
  type SharedFileAccess
} from "./shared-files.js"
import { toolRefusal } from "./tool-failure.js"
import { artifactHandle } from "../artifacts/artifact-handle.js"
import { approvalCard, opt, optDesc, runEffect } from "./tool-kit.js"

const MAX_TRANSFER_BYTES = 100 * 1024 * 1024
const MAX_EXPORT_BYTES = 10 * 1024 * 1024

export const UploadParametersSchema = Schema.Struct({
  account_ref: Schema.NonEmptyString.annotate({
    description: "Connected Google Drive account email or id."
  }),
  file: FileRefSchema.annotate({
    description:
      "The file to upload: a local path, a saved file name, or an image attachment number from chat_files_list."
  }),
  name: optStr(
    "File name in Drive, up to 255 characters. Defaults to the file's own name.",
    1,
    255
  ),
  folder: optDesc(
    Schema.NonEmptyString,
    "Destination folder: its file_ref exactly as drive_search printed it, or its Drive URL. Omit for the root of My Drive."
  ),
  operation_key: strField(
    "Stable name for this upload within this chat and account. Reuse it on retry; a changed upload needs a new key.",
    1,
    500
  )
})
type UploadInput = typeof UploadParametersSchema.Type
type Ctx = ToolContext<ServerRunContext>

interface DriveFileServices {
  readonly google: GoogleToolConnections
  readonly files: SharedFileAccess
  readonly uploads: DriveUploadStore["Service"]
}

const savedFiles = Schema.fromJsonString(Schema.Array(PreparedFileSchema))
const generatedIds = decodeGoogle(
  Schema.Struct({
    ids: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(1))
  }),
  { service: "google_drive", label: "reserved file id" }
)
const UploadApprovalSchema = Schema.Struct({
  request_hash: Schema.String,
  intent_hash: Schema.String,
  remote_file_id: Schema.String
})

const uploadMime = (value: string): string => {
  const mime = value.split(";")[0]?.trim() ?? ""
  if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u.test(mime)) {
    throw toolRefusal(
      "This file has an invalid media type and cannot be uploaded.",
      "Unsupported file type"
    )
  }
  return mime
}

const keyFor = (google: GoogleToolConnections, input: UploadInput, ctx: Ctx): DriveUploadKey => ({
  sessionId: ctx.run.sessionId,
  account: accountEmail(google, input.account_ref).toLowerCase(),
  operationKey: input.operation_key
})

const requestHash = (input: UploadInput, key: DriveUploadKey): string =>
  sha256Hex(
    JSON.stringify({
      account: key.account,
      file: input.file,
      name: input.name ?? null,
      folder: input.folder ?? null,
      operation: key.operationKey
    })
  )

const decodeUploadFile = (
  record: DriveUploadReservation
): readonly [PreparedFile, ReadonlyArray<PreparedFile>] => {
  const result = Schema.decodeUnknownOption(savedFiles)(record.snapshotJson)
  const file = Option.isSome(result) && result.value.length === 1 ? result.value[0] : undefined
  if (file === undefined || Option.isNone(result)) {
    throw toolRefusal(
      "The saved Drive upload file is unavailable. Nothing was uploaded.",
      "Drive upload unavailable"
    )
  }
  return [file, result.value]
}

const requireRequest = (record: DriveUploadReservation, hash: string): void => {
  if (record.requestHash !== hash) {
    throw toolRefusal(
      "This upload name already belongs to another file or destination. Retry the original request, or use a new operation_key for a different upload.",
      "Upload request changed"
    )
  }
}

const uploadOutput = (
  result: string,
  account: string,
  remote: DriveFileMetadata,
  file: PreparedFile
) => ({
  result,
  preview: `Uploaded ${remote.name}`,
  data: {
    file_ref: `${account}:${remote.id}`,
    name: remote.name,
    mime_type: remote.mimeType,
    byte_length: file.size,
    sha256: file.sha256,
    url: remote.url
  }
})

const ExportParametersSchema = Schema.Struct({
  file_ref: DriveFileRefSchema,
  export_mime_type: Schema.Literals([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/csv",
    "text/tab-separated-values",
    "text/html"
  ]).annotate({
    description:
      "Format to export to. Docs: PDF, Word, plain text or HTML. Sheets: Excel, PDF, or CSV or TSV (first sheet only). Slides: PowerPoint, PDF or plain text."
  })
})
const DownloadParametersSchema = Schema.Struct({ file_ref: DriveFileRefSchema })

const READ_GRANT: GoogleGrantDescription = {
  grant: "drive_read",
  what: "read and download Drive files",
  note: "Approving asks Google for read-only access to Drive file contents. It does not allow edits or sharing."
}

const EXPORT_FORMATS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [GOOGLE_MIME.document]: {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "text/plain": "txt",
    "text/html": "html"
  },
  [GOOGLE_MIME.spreadsheet]: {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/csv": "csv",
    "text/tab-separated-values": "tsv"
  },
  [GOOGLE_MIME.presentation]: {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "text/plain": "txt"
  }
}

const exportExtension = (
  sourceMime: string,
  targetMime: string | undefined
): string | undefined => {
  if (!sourceMime.startsWith("application/vnd.google-apps.")) {
    if (targetMime !== undefined)
      throw toolRefusal(
        "This is an ordinary file. Omit export_mime_type to download its original bytes.",
        "Export not supported"
      )
    return undefined
  }
  if (targetMime === undefined)
    throw toolRefusal(
      "Choose export_mime_type to download this Google document, such as application/pdf.",
      "Choose an export format"
    )
  const targets = EXPORT_FORMATS[sourceMime]
  if (targets === undefined)
    throw toolRefusal(
      "Only Google Docs, Sheets and Slides can be exported. Forms, Drawings, Sites and shortcuts cannot.",
      "Unsupported Google file"
    )
  const extension = targets[targetMime]
  if (extension === undefined)
    throw toolRefusal(
      "This Google file cannot be exported to that format. Docs support PDF, DOCX, TXT or HTML; Sheets support PDF, XLSX, CSV or TSV; Slides support PDF, PPTX or TXT. CSV and TSV export only the first sheet.",
      "Unsupported export format"
    )
  return extension
}

const STRONG_ROLES: ReadonlySet<string> = new Set(["owner", "organizer", "fileOrganizer", "writer"])
const ShareRoleSchema = Schema.Literals(["reader", "writer"] as const)
const ShareParametersSchema = Schema.Struct({
  file_ref: DriveFileRefSchema,
  recipient: Schema.String.check(
    Schema.isMinLength(3),
    Schema.isMaxLength(320),
    Schema.isPattern(/^[^@\s]+@[^@\s]+$/u)
  ).annotate({ description: "Email address of the one person to share with." }),
  role: ShareRoleSchema.annotate({
    description: "Grant this person read or edit access. No public or domain sharing."
  })
})
const PermissionSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  type: optS,
  role: optS,
  emailAddress: optS
})
const decodePermissions = decodeGoogle(
  Schema.Struct({
    permissions: opt(Schema.Array(PermissionSchema)),
    nextPageToken: optS
  }),
  { service: "google_drive", label: "file permissions" }
)
const decodePermission = decodeGoogle(PermissionSchema, {
  service: "google_drive",
  label: "permission"
})
const ShareApprovalSchema = Schema.Struct({
  account: Schema.String,
  file_id: Schema.String,
  recipient: Schema.String,
  role: ShareRoleSchema
})
const SHARE_GRANT: GoogleGrantDescription = {
  grant: "drive_manage",
  what: "change Drive file access",
  note: "Google requires Drive management access to grant access to existing files. Only the person and role shown on this card will be changed."
}

export const makeDriveFileTools = (services: DriveFileServices): ReadonlyArray<ServerTool> => {
  const { google, files, uploads } = services
  const call = makeGoogleClient(google, "google_drive")
  const reserveUpload = async (input: UploadInput, ctx: Ctx): Promise<DriveUploadReservation> => {
    if (input.folder !== undefined) parseFileRef(input.folder)
    const key = keyFor(google, input, ctx)
    const hash = requestHash(input, key)
    const existing = await runEffect(uploads.get(key), ctx.signal)
    if (existing !== undefined) {
      requireRequest(existing, hash)
      return existing
    }
    const prepared = await files.prepare({
      ctx,
      refs: [input.file],
      key: `drive-upload:${key.account}:${key.operationKey}`,
      maxBytes: MAX_TRANSFER_BYTES
    })
    const file = prepared[0]
    if (file === undefined) throw toolRefusal("Choose one file to upload.", "No upload file")
    const intentHash = sha256Hex(
      JSON.stringify({
        account: key.account,
        name: input.name ?? file.name,
        folder: input.folder ?? null,
        mediaType: uploadMime(file.media_type),
        sha256: file.sha256,
        size: file.size
      })
    )
    const response = await call(
      `${DRIVE_API}/generateIds?count=1&space=drive&type=files`,
      key.account,
      ctx.signal
    )
    const id = generatedIds(response.value).ids[0]
    if (id === undefined) {
      throw toolRefusal("Google Drive did not reserve an upload id.", "Upload unavailable")
    }
    const record = await runEffect(
      uploads.reserve({
        ...key,
        requestHash: hash,
        intentHash,
        remoteFileId: id,
        snapshotJson: JSON.stringify(prepared)
      }),
      ctx.signal
    )
    requireRequest(record, hash)
    return record
  }
  const existingRemote = (record: DriveUploadReservation, signal: AbortSignal) =>
    runEffect(
      google
        .request({
          service: "google_drive",
          url: urlWith(`${DRIVE_API}/${encodeURIComponent(record.remoteFileId)}`, {
            fields: DRIVE_FILE_METADATA_FIELDS,
            supportsAllDrives: "true"
          }),
          accountRef: record.account,
          init: { signal }
        })
        .pipe(
          Effect.map((response) => decodeDriveFileMetadata(response.value, response.account.email)),
          Effect.catch((error) =>
            error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http && error.diagnostic.status === 404
              ? Effect.succeed(undefined)
              : Effect.fail(googleToolFailure(error, "google_drive", record.account))
          )
        ),
      signal
    )
  return [
    defineServerTool({
      name: "drive_upload",
      summary: "Uploads a file to Google Drive.",
      discovery: { group: "drive_files" },
      description:
        "Upload one chat attachment, generated artifact, or allowed local file to Google Drive, up to 100 MiB. The approval card fixes the exact bytes, so later changes to the file are not uploaded. Reuse operation_key for retries, including after a lost response; it never creates a second file. Returns metadata and file_ref, not file contents.",
      parameters: Schema.toStandardSchemaV1(UploadParametersSchema),
      metadata: googleWriteMeta(
        "google_drive",
        "Upload Drive File",
        "Upload this file to Google Drive.",
        { concurrency_group: "drive_write", destructive: false, always_ask: true, idempotent: true }
      ),
      approvalPrompt: async (input, ctx) => {
        const record = await reserveUpload(input, ctx)
        const [file, prepared] = decodeUploadFile(record)
        return approvalCard({
          preview: `Upload ${input.name ?? file.name} to Drive`,
          title: "Upload this file to Google Drive?",
          approve_label: "Upload",
          fields: [
            ["Account", record.account],
            ["File", `${input.name ?? file.name} · ${formatBytes(file.size)}`],
            ["Folder", input.folder === undefined ? "My Drive" : parseFileRef(input.folder).id]
          ],
          note: "Only the saved copy shown here will be uploaded. File access is unchanged.",
          data: {
            request_hash: record.requestHash,
            intent_hash: record.intentHash,
            remote_file_id: record.remoteFileId,
            shared_files: preparedFilesApproval({
              key: `drive-upload:${record.account}:${record.operationKey}`,
              refs: [input.file],
              files: prepared,
              intent: { request_hash: record.requestHash, intent_hash: record.intentHash }
            })
          }
        })
      },
      execute: async (input, ctx, effects) => {
        const approved = Schema.decodeUnknownOption(UploadApprovalSchema)(ctx.approval?.data)
        if (Option.isNone(approved)) {
          throw toolRefusal(
            "Approve this upload before it sends the file to Google Drive.",
            "Upload approval required"
          )
        }
        const key = keyFor(google, input, ctx)
        const record = await runEffect(uploads.get(key), ctx.signal)
        if (record === undefined)
          throw toolRefusal(
            "The saved upload record is missing. Nothing was uploaded.",
            "Upload unavailable"
          )
        requireRequest(record, requestHash(input, key))
        if (
          approved.value.request_hash !== record.requestHash ||
          approved.value.intent_hash !== record.intentHash ||
          approved.value.remote_file_id !== record.remoteFileId
        )
          throw toolRefusal(
            "The upload approval belongs to a different file or destination.",
            "Upload approval changed"
          )
        const [file, prepared] = decodeUploadFile(record)
        await effects.target(
          { source: "google_drive", objectId: record.remoteFileId, title: input.name ?? file.name },
          { creates: true }
        )
        const previous = await existingRemote(record, ctx.signal)
        if (previous !== undefined) {
          if (
            previous.trashed === true ||
            previous.appProperties?.["ardenUploadIntent"] !== record.intentHash ||
            previous.size !== file.size ||
            previous.name !== (input.name ?? file.name) ||
            previous.mimeType !== uploadMime(file.media_type)
          )
            throw toolRefusal(
              "The reserved Drive file was deleted or changed. Arden will not replace it or create a duplicate. Use a new operation_key only if you want a new upload.",
              "Drive upload changed"
            )
          const remoteContent = await call(
            `${DRIVE_API}/${encodeURIComponent(record.remoteFileId)}?alt=media&supportsAllDrives=true`,
            record.account,
            ctx.signal,
            { response: { kind: "binary", maxBytes: MAX_TRANSFER_BYTES } }
          )
          if (
            !(remoteContent.value instanceof Uint8Array) ||
            sha256Hex(remoteContent.value) !== file.sha256
          )
            throw toolRefusal(
              "The Drive file no longer contains the approved bytes. Nothing was replaced or uploaded.",
              "Drive file changed"
            )
          await runEffect(uploads.confirm(key), ctx.signal)
          effects.applied()
          return uploadOutput(
            `The file is already uploaded: ${previous.name}.`,
            record.account,
            previous,
            file
          )
        }
        if (record.status === DRIVE_UPLOAD_STATUS.confirmed)
          throw toolRefusal(
            "The previously uploaded Drive file is missing. Arden will not create another file on retry.",
            "Drive file unavailable"
          )
        const content = (
          await files.read({ ctx, files: prepared, maxBytes: MAX_TRANSFER_BYTES })
        )[0]
        if (content === undefined)
          throw toolRefusal(
            "The saved file is unavailable. Nothing was uploaded.",
            "Upload file unavailable"
          )
        let boundary = `arden-${randomUUID()}`
        while (content.bytes.includes(boundary)) boundary += "x"
        const mime = uploadMime(file.media_type)
        const metadata = {
          id: record.remoteFileId,
          name: input.name ?? file.name,
          mimeType: mime,
          appProperties: { ardenUploadIntent: record.intentHash },
          ...(input.folder === undefined ? {} : { parents: [parseFileRef(input.folder).id] })
        }
        const body = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`
          ),
          content.bytes,
          Buffer.from(`\r\n--${boundary}--\r\n`)
        ])
        const url = urlWith("https://www.googleapis.com/upload/drive/v3/files", {
          uploadType: "multipart",
          supportsAllDrives: "true",
          fields: DRIVE_FILE_METADATA_FIELDS
        })
        try {
          const response = await call(url, record.account, ctx.signal, {
            init: {
              method: "POST",
              headers: { "content-type": `multipart/related; boundary=${boundary}` },
              body
            },
            effects
          })
          const created = decodeDriveFileMetadata(response.value, record.account)
          if (created.id !== record.remoteFileId) {
            throw toolRefusal(
              "Google Drive returned a different file id. Check the reserved file before retrying.",
              "Unexpected Drive file"
            )
          }
          await runEffect(uploads.confirm(key), ctx.signal)
          return uploadOutput(
            `Uploaded ${created.name} to Google Drive.`,
            record.account,
            created,
            file
          )
        } catch (cause) {
          if (ctx.signal.aborted || cause instanceof PauseRequested) throw cause
          throw toolRefusal(
            `${errorMessage(cause)} Retry the same request with operation_key "${record.operationKey}"; Arden will check and reuse file ${record.remoteFileId}, without creating a duplicate.`,
            "Drive upload not confirmed"
          )
        }
      }
    }),
    ...[false, true].map((exportFile) => {
      const ParametersSchema = exportFile ? ExportParametersSchema : DownloadParametersSchema
      return defineGoogleTool({
        google,
        grant: {
          ...READ_GRANT,
          target: (input: typeof ParametersSchema.Type) => ({
            accountRef: parseFileRef(input.file_ref).accountRef
          })
        },
        name: exportFile ? "drive_export" : "drive_download",
        summary: exportFile
          ? "Exports a Google document as a reusable file."
          : "Downloads a Google Drive file for reuse.",
        discovery: { group: "drive_files" },
        description: exportFile
          ? "Export a native Google Doc, Sheet or Slide to a chosen file format, up to 10 MiB. Other Google file types cannot be exported. Search lists metadata first; export only when content is needed. Returns a reusable file name and metadata, never base64 file contents. CSV and TSV export only the first sheet."
          : "Download an ordinary Drive file, up to 100 MiB, only when its content is needed. Search and Calendar reads list metadata first. Returns a reusable file name, MIME type and size. Use drive_export for native Google Docs, Sheets and Slides.",
        parameters: Schema.toStandardSchemaV1(ParametersSchema),
        metadata: googleWriteMeta(
          "google_drive",
          exportFile ? "Export Drive File" : "Download Drive File",
          "Save a Drive file as a reusable chat attachment.",
          {
            effect: "local_files",
            concurrency_group: "conversation_artifacts",
            destructive: false,
            default_approval: "approve",
            idempotent: true
          }
        ),
        execute: async (input, ctx, effects) => {
          const file = await readDriveFileMetadata({
            google,
            fileRef: input.file_ref,
            signal: ctx.signal
          })
          if (file.canDownload === false)
            throw toolRefusal(
              "Google Drive does not allow this account to download this file. Ask its owner for download access.",
              "Download permission denied"
            )
          if (file.mimeType === GOOGLE_MIME.folder)
            throw toolRefusal(
              "A Drive folder cannot be downloaded as one file with this tool. Search for and download its files individually.",
              "Choose a file"
            )
          const exportMime =
            "export_mime_type" in input && typeof input.export_mime_type === "string"
              ? input.export_mime_type
              : undefined
          const isGoogleNative = file.mimeType.startsWith("application/vnd.google-apps.")
          if (exportFile !== isGoogleNative)
            throw toolRefusal(
              exportFile
                ? "Use drive_download for this ordinary file; it does not need exporting."
                : "Use drive_export and choose a format to download this native Google document.",
              exportFile ? "Export not supported" : "Choose an export format"
            )
          const extension = exportExtension(file.mimeType, exportMime)
          const limit = extension === undefined ? MAX_TRANSFER_BYTES : MAX_EXPORT_BYTES
          if (extension === undefined && file.size !== undefined && file.size > limit)
            throw toolRefusal(
              "This Drive file exceeds 100 MiB and cannot be downloaded by Arden.",
              "File too large"
            )
          const url = urlWith(
            `${DRIVE_API}/${encodeURIComponent(file.id)}${extension === undefined ? "" : "/export"}`,
            extension === undefined
              ? { alt: "media", supportsAllDrives: "true" }
              : { mimeType: exportMime ?? "application/pdf" }
          )
          const response = await call(url, file.account, ctx.signal, {
            response: { kind: "binary", maxBytes: limit }
          })
          if (!(response.value instanceof Uint8Array))
            throw toolRefusal("Google Drive did not return file bytes.", "Invalid download")
          const sha256 = sha256Hex(response.value)
          const filename = extension === undefined ? file.name : `${file.name}.${extension}`
          const mediaType = exportMime ?? file.mimeType
          const identity = sha256Hex(
            JSON.stringify({ sha256, filename, mediaType, title: file.name })
          )
          const saved = await files.publish({
            ctx,
            key: `drive-download:${file.account}:${file.id}:${identity}`,
            name: filename,
            bytes: Buffer.from(response.value),
            mediaType
          })
          if (saved.kind !== PREPARED_FILE.snapshot) {
            throw toolRefusal("The downloaded file could not be saved.", "Download unavailable")
          }
          effects.applied()
          return {
            result: `Saved ${saved.name}. Reuse ${artifactHandle({ filename: saved.name, ref: saved.artifact_ref })} in email, Drive, or browser uploads.`,
            preview: `Downloaded ${saved.name}`,
            data: {
              artifact_ref: saved.artifact_ref,
              file_ref: `${file.account}:${file.id}`,
              filename: saved.name,
              mime_type: saved.media_type,
              byte_length: saved.size,
              sha256: saved.sha256
            }
          }
        }
      })
    }),
    defineGoogleTool({
      google,
      grant: {
        ...SHARE_GRANT,
        target: (input: typeof ShareParametersSchema.Type) => ({
          accountRef: parseFileRef(input.file_ref).accountRef
        })
      },
      name: "drive_share_file",
      summary: "Grants someone access to a Drive file.",
      discovery: { group: "drive_files" },
      description:
        "Explicitly grant one person read or edit access to a Drive file. Use separately from attaching the file to Calendar; attaching a link does not grant access. Existing equal or stronger access is left unchanged. Google emails a sharing notification only when the person had no access before; raising reader to writer sends none. Requires the user's approval.",
      parameters: Schema.toStandardSchemaV1(ShareParametersSchema),
      metadata: googleWriteMeta(
        "google_drive",
        "Share Drive File",
        "Grant this person access to a Drive file.",
        { concurrency_group: "drive_write", destructive: false, always_ask: true, idempotent: true }
      ),
      approvalPrompt: async (input, ctx) => {
        const file = await readDriveFileMetadata({
          google,
          fileRef: input.file_ref,
          signal: ctx.signal
        })
        return approvalCard({
          preview: `Share ${file.name} with ${input.recipient}`,
          title: "Share this Drive file?",
          approve_label: "Share",
          fields: [
            ["Account", file.account],
            ["File", file.name],
            ["Person", input.recipient],
            ["Access", input.role === "reader" ? "Read" : "Edit"]
          ],
          note: "This grants access to the live Drive file, including future edits.",
          data: {
            account: file.account,
            file_id: file.id,
            recipient: input.recipient.toLowerCase(),
            role: input.role
          }
        })
      },
      execute: async (input, ctx, effects) => {
        const approved = Schema.decodeUnknownOption(ShareApprovalSchema)(ctx.approval?.data)
        const ref = parseFileRef(input.file_ref)
        if (
          Option.isNone(approved) ||
          approved.value.file_id !== ref.id ||
          approved.value.recipient !== input.recipient.toLowerCase() ||
          approved.value.role !== input.role
        )
          throw toolRefusal(
            "Approve the exact file, person and access level before sharing.",
            "Sharing approval required"
          )
        const file = await readDriveFileMetadata({
          google,
          fileRef: input.file_ref,
          signal: ctx.signal
        })
        if (file.account !== approved.value.account)
          throw toolRefusal(
            "The sharing account changed after approval. Nothing was shared.",
            "Sharing account changed"
          )
        const endpoint = `${DRIVE_API}/${encodeURIComponent(file.id)}/permissions`
        let page: string | undefined
        let existing: typeof PermissionSchema.Type | undefined
        do {
          const response = await call(
            urlWith(endpoint, {
              fields: "nextPageToken,permissions(id,type,role,emailAddress)",
              supportsAllDrives: "true",
              pageSize: "100",
              pageToken: page
            }),
            file.account,
            ctx.signal
          )
          const body = decodePermissions(response.value)
          existing = (body.permissions ?? []).find(
            (entry) =>
              entry.type === "user" &&
              entry.emailAddress?.toLowerCase() === input.recipient.toLowerCase()
          )
          page = existing === undefined ? body.nextPageToken : undefined
        } while (page !== undefined)
        if (
          existing !== undefined &&
          (existing.role === input.role ||
            (existing.role === "commenter" && input.role === "reader") ||
            (existing.role !== undefined && STRONG_ROLES.has(existing.role)))
        ) {
          return {
            result: `${input.recipient} already has the requested access to ${file.name}.`,
            preview: "File access unchanged",
            data: {
              file_ref: `${file.account}:${file.id}`,
              recipient: input.recipient,
              role: existing.role
            }
          }
        }
        await effects.target({
          source: "google_drive",
          objectId: file.id,
          title: file.name,
          href: file.url
        })
        const url = urlWith(
          existing === undefined ? endpoint : `${endpoint}/${encodeURIComponent(existing.id)}`,
          {
            supportsAllDrives: "true",
            fields: "id,type,role,emailAddress",
            sendNotificationEmail: existing === undefined ? "true" : undefined
          }
        )
        const response = await call(url, file.account, ctx.signal, {
          effects,
          init: jsonInit(
            existing === undefined ? "POST" : "PATCH",
            existing === undefined
              ? { type: "user", emailAddress: input.recipient, role: input.role }
              : { role: input.role }
          )
        })
        const changed = decodePermission(response.value)
        return {
          result: `Granted ${input.role === "reader" ? "read" : "edit"} access to ${input.recipient} for ${file.name}.`,
          preview: `Shared ${file.name}`,
          data: {
            file_ref: `${file.account}:${file.id}`,
            recipient: input.recipient,
            role: changed.role,
            permission_id: changed.id
          }
        }
      }
    })
  ]
}
