import { APPROVAL_FIELD_LABEL } from "@arden-hq/protocol/chat"
import { formatBytes } from "@arden-hq/std/count"
import { after, type Timer } from "@arden-hq/std/timer"
import { ToolExecutionError, type ToolContext } from "@arden-hq/loop"
import { Effect, Schema, SchemaTransformation } from "effect"
import { rmSync } from "node:fs"
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  BrowserClient,
  BrowserClientError,
  MAX_UPLOAD_FILES,
  ProfileRefSchema,
  TabRefSchema
} from "../browser/service.js"
import type { JsonObject } from "../persistence/json.js"
import { currentMillis } from "../runtime/clock.js"
import {
  nodeRefSchema,
  OriginSchema,
  originIssues,
  PageAfterSchema,
  SnapshotRefSchema
} from "./browser-parameters.js"
import {
  afterSnapshotForAction,
  browserOutput,
  browserWriteMeta,
  claimObservedRevision,
  OUTCOME_UNKNOWN_PREVIEW,
  runBrowserForRun,
  withPageAfter
} from "./browser-support.js"
import { defineServerTool, type ServerApprovalPrompt } from "./define.js"
import { grantData, offerFolderGrant } from "./folder-grant.js"
import type { ServerRunContext } from "./run-context.js"
import {
  createSharedFileAccess,
  FileRefSchema,
  PREPARED_FILE,
  PreparedFileSchema,
  preparedFilesApproval,
  sharedFileServices,
  type PreparedFile,
  type ResolvedFile,
  type SharedFileServices
} from "./shared-files.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard, opt, strField } from "./tool-kit.js"

const BareUploadPathSchema = strField(
  "A local file path, or a managed-output reference shown by a tool.",
  1,
  4_096
).pipe(
  Schema.decodeTo(
    Schema.Struct({
      path: strField("A local file path, or a managed-output reference shown by a tool.", 1, 4_096)
    }),
    SchemaTransformation.transform({
      decode: (filePath) => ({ path: filePath }),
      encode: (ref) => ref.path
    })
  )
)

export const UploadFileRefSchema = Schema.Union([FileRefSchema, BareUploadPathSchema])

export const UploadParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Tab of the latest interactive snapshot, the one that shows the file field."
  }),
  profile_ref: ProfileRefSchema.annotate({
    description: "Exact profile_ref for the snapshotted tab; it must still match at execution."
  }),
  origin: OriginSchema.annotate({
    description: "Exact current HTTP(S) origin of the tab, such as https://example.com."
  }),
  node_ref: nodeRefSchema(
    'The @eN ref of the file input field from that snapshot (usually shown with value="No file chosen" or a filename, not a companion Upload/Replace button).'
  ),
  files: Schema.Array(UploadFileRefSchema)
    .check(Schema.isMinLength(1), Schema.isMaxLength(MAX_UPLOAD_FILES))
    .annotate({
      description: `1-${MAX_UPLOAD_FILES} files to put in the field; each is a path string, { path }, { artifact_ref }, or { attachment } number.`
    }),
  snapshot_ref: SnapshotRefSchema,
  snapshot: opt(PageAfterSchema)
}).check(Schema.makeFilter((input) => originIssues(input.origin)))

const isUploadApproval = Schema.is(
  Schema.Struct({
    tab_ref: Schema.String,
    profile_ref: Schema.String,
    origin: Schema.String,
    node_ref: Schema.String,
    snapshot_ref: Schema.String,
    expected_revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    files: Schema.Array(PreparedFileSchema)
  })
)

type UploadInput = typeof UploadParametersSchema.Type
type UploadCtx = ToolContext<ServerRunContext>

const uploadIntent = (input: UploadInput): JsonObject => ({
  tab_ref: input.tab_ref,
  profile_ref: input.profile_ref,
  origin: input.origin,
  node_ref: input.node_ref,
  snapshot_ref: input.snapshot_ref
})

const resolveUploadRevision = (input: UploadInput, ctx: UploadCtx): number => {
  if (ctx.approval === undefined)
    return claimObservedRevision(
      ctx.run.browserObservations,
      input.tab_ref,
      input.snapshot_ref,
      ctx.toolCallId
    )
  const approved = ctx.approval.data
  if (
    !isUploadApproval(approved) ||
    approved.tab_ref !== input.tab_ref ||
    approved.profile_ref !== input.profile_ref ||
    approved.origin !== input.origin ||
    approved.node_ref !== input.node_ref ||
    approved.snapshot_ref !== input.snapshot_ref
  )
    throw toolRefusal("This upload's card named another tab or site.", "Card mismatch")
  return approved.expected_revision
}

export interface StagedUploadFiles {
  readonly paths: ReadonlyArray<string>
  readonly cleanup: () => Promise<void>
  readonly retain: () => void
}

const STAGED_UPLOAD_PREFIX = "arden-upload-"
const STAGED_UPLOAD_TTL_MS = 30 * 60 * 1_000
const retainedUploadFolders = new Map<string, Timer>()
let exitHookRegistered = false
let staleSweepStarted = false

const removeStagedFolderSync = (folder: string): void => {
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    return
  }
}

const registerUploadExitCleanup = (): void => {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once("exit", () => {
    for (const [folder, timer] of retainedUploadFolders) {
      timer.cancel()
      removeStagedFolderSync(folder)
    }
    retainedUploadFolders.clear()
  })
}

const sweepStaleUploadFolders = async (rootDir: string, ttlMs: number): Promise<void> => {
  try {
    const entries = await readdir(rootDir, { withFileTypes: true })
    const cutoff = currentMillis() - ttlMs
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(STAGED_UPLOAD_PREFIX))
        .map(async (entry) => {
          const full = path.join(rootDir, entry.name)
          if (retainedUploadFolders.has(full)) return
          const info = await stat(full).catch(() => undefined)
          if (info !== undefined && info.mtimeMs < cutoff) {
            await rm(full, { recursive: true, force: true }).catch(() => undefined)
          }
        })
    )
  } catch {
    return
  }
}

export const disposeRetainedUploadFolders = async (): Promise<void> => {
  const folders = [...retainedUploadFolders.keys()]
  for (const timer of retainedUploadFolders.values()) timer.cancel()
  retainedUploadFolders.clear()
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
}

export const stageUploadFiles = async (
  files: ReadonlyArray<ResolvedFile>,
  options: { readonly rootDir?: string; readonly ttlMs?: number } = {}
): Promise<StagedUploadFiles> => {
  const rootDir = options.rootDir ?? tmpdir()
  const ttlMs = options.ttlMs ?? STAGED_UPLOAD_TTL_MS
  if (options.rootDir === undefined && !staleSweepStarted) {
    staleSweepStarted = true
    void sweepStaleUploadFolders(rootDir, ttlMs)
  }
  const folders: Array<string> = []
  const cleanup = async (): Promise<void> => {
    for (const folder of folders) {
      const timer = retainedUploadFolders.get(folder)
      if (timer !== undefined) {
        timer.cancel()
        retainedUploadFolders.delete(folder)
      }
    }
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
  }
  const retain = (): void => {
    registerUploadExitCleanup()
    for (const folder of folders) {
      if (retainedUploadFolders.has(folder)) continue
      const timer = after(
        ttlMs,
        () => {
          retainedUploadFolders.delete(folder)
          void rm(folder, { recursive: true, force: true }).catch(() => undefined)
        },
        { unref: true }
      )
      retainedUploadFolders.set(folder, timer)
    }
  }
  try {
    const paths: Array<string> = []
    for (const file of files) {
      const folder = await mkdtemp(path.join(rootDir, STAGED_UPLOAD_PREFIX))
      folders.push(folder)
      const target = path.join(folder, file.filename)
      await writeFile(target, file.bytes, { mode: 0o600 })
      paths.push(target)
    }
    return { paths, cleanup, retain }
  } catch (cause) {
    await cleanup()
    throw cause
  }
}

export const browserUploadTools = Effect.gen(function* () {
  const services: SharedFileServices & { readonly browser: BrowserClient["Service"] } = {
    ...(yield* sharedFileServices),
    browser: yield* BrowserClient
  }
  const files = createSharedFileAccess(services)
  const prepareUpload = (input: UploadInput, ctx: UploadCtx) =>
    files.prepare({ ctx, refs: input.files, key: ctx.toolCallId, allowOutside: true })

  const uploadPrompt = async (
    input: UploadInput,
    ctx: UploadCtx,
    prepared: ReadonlyArray<PreparedFile>
  ): Promise<ServerApprovalPrompt> => {
    const outside = prepared.filter((file) => file.kind === PREPARED_FILE.outside)
    const grant =
      outside.length === 0
        ? undefined
        : await offerFolderGrant(
            services,
            ctx,
            outside.map((file) => file.path)
          )
    const site = new URL(input.origin).host
    const hasOutside = outside.length > 0
    const outsideNote =
      prepared.length === 1
        ? "This file is outside the folders Arden can use."
        : "Some of these files are outside the folders Arden can use."
    return approvalCard({
      preview: `Upload ${prepared.map((file) => file.name).join(", ")} to ${site}`,
      title: `Upload ${prepared.length === 1 ? "a file" : `${prepared.length} files`} to ${site}?`,
      fields: [
        ...prepared.flatMap((file) => [
          ["File", `${file.name} · ${formatBytes(file.size)}`] as const,
          file.kind === PREPARED_FILE.outside && (["Path", file.path] as const)
        ]),
        [APPROVAL_FIELD_LABEL.site, input.origin]
      ],
      approve_label: hasOutside ? "Upload once" : "Upload",
      note: hasOutside ? outsideNote : undefined,
      data: {
        ...uploadIntent(input),
        expected_revision: resolveUploadRevision(input, ctx),
        files: prepared,
        shared_files: preparedFilesApproval({
          key: ctx.toolCallId,
          refs: input.files,
          files: prepared,
          intent: uploadIntent(input)
        }),
        ...(hasOutside ? { reviewer: "user" } : {}),
        ...(grant === undefined ? {} : grantData(grant))
      }
    })
  }

  return [
    defineServerTool({
      name: "browser_upload",
      summary: "Uploads a file to a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Put one or more files into a file field on a page, authorized by the latest interactive snapshot of the same tab (like browser_act). Files can be images the user attached in this chat, files Arden made (saved file name or managed-output reference), or files on this Mac by path. An upload sends the file to the site: it follows the user's rules and approval mode like any other send, so use it only when the user wants that file on that site. A file outside the Local folders is fine to ask for: the user's card names its path and lets them upload it once or add its folder. Call the tool rather than asking the user to attach or move the file. Hidden files, keys and credentials, and Arden's own data are refused; tell the user the reason. Uploading fills the field only; submitting the form is a separate browser_act, built from the page this call returns.",
      parameters: Schema.toStandardSchemaV1(UploadParametersSchema),
      metadata: browserWriteMeta({
        display_name: "Upload file",
        approval_preview: "Upload a file to this site.",
        default_approval: "ask",
        refuse_unattended: true,
        idempotent: false,
        code_mode: false
      }),
      impact: () => ({ kind: "outward", category: "external_send" }),
      site: (input) => input.origin,
      approvalRequirement: async (input, ctx) => {
        const prepared = await prepareUpload(input, ctx)
        return prepared.some((file) => file.kind === PREPARED_FILE.outside)
          ? uploadPrompt(input, ctx, prepared)
          : undefined
      },
      approvalPrompt: async (input, ctx) =>
        uploadPrompt(input, ctx, await prepareUpload(input, ctx)),
      execute: async (input, ctx, effects) => {
        const expectedRevision = resolveUploadRevision(input, ctx)
        const approvedFiles = await files.forExecution({
          ctx,
          refs: input.files,
          key: ctx.toolCallId,
          intent: uploadIntent(input)
        })
        const after = afterSnapshotForAction(ctx, {
          tabRef: input.tab_ref,
          after: input.snapshot,
          navigates: false
        })
        const staged = await stageUploadFiles(approvedFiles)
        let keepStaged = false
        try {
          const uploaded = await runBrowserForRun(
            services.browser,
            ctx,
            {
              type: "upload",
              tabRef: input.tab_ref,
              profileRef: input.profile_ref,
              origin: input.origin,
              expectedRevision,
              nodeRef: input.node_ref,
              files: staged.paths,
              ...(after === undefined ? {} : { after })
            },
            ctx.signal,
            { effects }
          )
          keepStaged = true
          staged.retain()
          return browserOutput(
            await withPageAfter(services.browser, ctx, uploaded, {
              tabRef: input.tab_ref,
              after: input.snapshot,
              navigates: false
            })
          )
        } catch (cause) {
          if (
            (cause instanceof BrowserClientError && cause.outcomeUnknown) ||
            (cause instanceof ToolExecutionError && cause.preview === OUTCOME_UNKNOWN_PREVIEW)
          ) {
            keepStaged = true
            staged.retain()
          }
          throw cause
        } finally {
          if (!keepStaged) await staged.cleanup()
        }
      }
    })
  ]
})
