import {
  CONTENT_BLOCK_TYPE,
  ToolExecutionError,
  type ImageInput,
  type ToolResultOutput
} from "@arden-hq/loop"
import { APPROVAL_FIELD_LABEL } from "@arden-hq/protocol/chat"
import { IMAGE_MEDIA_TYPE } from "@arden-hq/std/message-vocabulary"
import { Effect, Exit, Option, Schema } from "effect"
import { stat } from "node:fs/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import { ScreenshotCaptureSchema } from "../artifacts/conversation-model.js"
import { ConversationArtifacts } from "../artifacts/conversation.js"
import { BrowserProcedures } from "../browser/procedures/service.js"
import {
  BROWSER_DISPOSITION,
  BROWSER_POINTER_ACTION,
  BROWSER_TOOL,
  BROWSER_WAIT_CONDITION,
  BrowserClient,
  type BrowserOutput
} from "../browser/service.js"
import { waivesRequirement } from "../execution/decide.js"
import { INERT, OUTWARD } from "../execution/impact.js"
import { fitPng } from "../content/content.js"
import { BrowserProcedureStore } from "../persistence/browser-procedures/store.js"
import { PAGE_TEXT_MAX_CHARS } from "../persistence/browser-procedures/model.js"
import type { JsonObject } from "../persistence/json.js"
import { PermissionRules } from "../persistence/permissions/rules.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { DataRoot } from "../runtime/data-root.js"
import { insideUsableFolder, type LocalPathServices } from "../storage/local-paths.js"
import type { BrowserElement } from "./action-targets.js"
import {
  ActParametersSchema,
  OpenParametersSchema,
  ScreenshotParametersSchema,
  SnapshotParametersSchema,
  WaitParametersSchema
} from "./browser-parameters.js"
import {
  actApprovalTitle,
  approvalTarget,
  decodeTargetSeen,
  makeBrowserStepsTool,
  mayNavigate,
  targetLabel,
  toBrowserTarget,
  withheldTextNotice
} from "./browser-steps.js"
import {
  afterSnapshotForAction,
  afterSnapshotForRead,
  browserOutput,
  browserReadMeta,
  browserWriteMeta,
  claimObservedRevision,
  findBrowserTab,
  learningOption,
  OriginSchema,
  originIssues,
  ProfileRefSchema,
  readPage,
  requireObservedRevision,
  runBrowserForRun,
  TabRefSchema,
  withPageAfter,
  withPageRead
} from "./browser-support.js"
import { webUrl } from "./browser-parameters.js"
import { bodyFields } from "./code-mode-result.js"
import { defineServerTool, type ServerApprovalPrompt, type ServerTool } from "./define.js"
import { cwdFor, displayFor, resolveFor } from "./file-tool-support.js"
import { actImpact } from "./input-impact.js"
import type { ServerRunContext } from "./run-context.js"
import {
  approvalPresentation,
  EMPTY_PARAMS,
  opt,
  params,
  readToolMeta,
  runEffect,
  strField
} from "./tool-kit.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import { artifactHandle } from "../artifacts/artifact-handle.js"
import { pointTarget, splitUiTarget, UI_TARGET, uiTargetData } from "./ui-target.js"

const ProcedurePageScope = Schema.Struct({
  origin: opt(Schema.String),
  tab: Schema.Struct({ profile_ref: Schema.String, url: opt(Schema.String) })
})

const withBrowserProcedures = async (
  procedures: BrowserProcedures["Service"],
  value: BrowserOutput
): Promise<BrowserOutput> => {
  const scope = Schema.decodeUnknownOption(ProcedurePageScope)(value.data)
  if (Option.isNone(scope)) return value
  const url = scope.value.tab.url
  const origin =
    scope.value.origin ?? (url !== undefined && URL.canParse(url) ? new URL(url).origin : undefined)
  if (origin === undefined || url === undefined) return value
  const available = await runEffect(
    procedures.discover(origin, scope.value.tab.profile_ref, url)
  ).catch(() => [])
  if (available.length === 0) return value
  return {
    ...value,
    result: `${value.result}\n\nSaved browser procedures available before acting: ${JSON.stringify(available)}. Use browser_procedure with this tab and this task's inputs when the entire task matches.`,
    data: {
      ...value.data,
      browser_procedures: available.map((p) => ({ ...p, inputs: p.inputs.map((f) => ({ ...f })) }))
    }
  }
}

export const preserveBrowserScreenshot = async (input: {
  readonly output: BrowserOutput
  readonly artifacts: ConversationArtifacts["Service"]
  readonly sessionId: string
  readonly runId: string
  readonly toolCallId: string
  readonly signal: AbortSignal
  readonly imageInput: ImageInput | undefined
}): Promise<ToolResultOutput> => {
  const capture = Schema.decodeUnknownExit(ScreenshotCaptureSchema)(input.output.data)
  const image = input.output.modelContent?.find((block) => block.type === CONTENT_BLOCK_TYPE.image)
  if (Exit.isFailure(capture) || image === undefined || image.media_type !== IMAGE_MEDIA_TYPE.png) {
    throw new ToolExecutionError("Browser screenshot returned no PNG or capture metadata", {
      preview: "Screenshot unavailable",
      retryable: true
    })
  }
  const bytes = Buffer.from(image.data, "base64")
  const manifest = await runEffect(
    input.artifacts
      .createImage({
        sessionId: input.sessionId,
        producerRunId: input.runId,
        toolCallId: input.toolCallId,
        source: { kind: "bytes", bytes },
        capture: capture.value,
        title: "Browser screenshot",
        summary: `Captured ${capture.value.url}`.slice(0, 500),
        mode: "normal",
        role: "working"
      })
      .pipe(
        Effect.mapError((error) =>
          toolFailure(
            {
              reason: error.reason,
              message: `The browser captured an image, but it could not be preserved: ${error.message}`
            },
            "Screenshot could not be saved"
          )
        )
      ),
    input.signal
  )
  const limits = input.imageInput?.limits
  const fitted = limits === undefined ? undefined : await fitPng({ bytes, limits }, input.signal)
  const resized =
    fitted !== undefined &&
    (fitted.source.width !== fitted.size.width || fitted.source.height !== fitted.size.height)
  return {
    result: [
      input.output.result,
      ...(resized
        ? [
            `The image you see is the full ${fitted.source.width}x${fitted.source.height} viewport, shown at ${fitted.size.width}x${fitted.size.height}. Fractional pointer coordinates use the whole image.`
          ]
        : []),
      `Saved screenshot as ${artifactHandle(manifest)}.`,
      `Source: ${capture.value.url}\nCaptured at: ${capture.value.captured_at}`,
      "Use artifact_export with this name and a destination path to reuse the PNG in project files. No manual saving is needed.",
      "To display it in chat, include this exact reference on its own line:",
      `visualize${JSON.stringify({
        ref: manifest.ref,
        title: manifest.title,
        summary: manifest.summary,
        mode: manifest.mode
      })}`
    ].join("\n"),
    preview: "Screenshot saved",
    data: {
      ...input.output.data,
      artifact_ref: manifest.ref,
      media_type: manifest.media_type,
      sha256: manifest.sha256,
      byte_length: manifest.byte_length
    },
    model_content: [
      fitted === undefined ? image : { ...image, data: fitted.data.toString("base64") }
    ]
  }
}

type ActInput = typeof ActParametersSchema.Type
type ToolCtx = {
  readonly run: ServerRunContext
  readonly signal: AbortSignal
  readonly approval?: { readonly data?: unknown } | undefined
}

const decodeOpenedTab = Schema.decodeUnknownOption(
  Schema.Struct({ tab: Schema.Struct({ tab_ref: Schema.String }) })
)
const isOpenApproval = Schema.is(Schema.Struct({ url: Schema.String }))
const isActionApproval = Schema.is(
  Schema.Struct({
    tab_ref: Schema.String,
    profile_ref: Schema.String,
    origin: Schema.String,
    action: Schema.String,
    expected_revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  })
)

const openedTab = (output: BrowserOutput): string | undefined =>
  Option.getOrUndefined(decodeOpenedTab(output.data))?.tab.tab_ref

const localPageTarget = (url: string): string | undefined => {
  if (/^file:/iu.test(url)) {
    try {
      return fileURLToPath(url)
    } catch {
      throw toolRefusal(`${url} is not a local file URL.`, "Invalid file URL")
    }
  }
  return url.startsWith("/") || url.startsWith("~") ? url : undefined
}

const localPages = (paths: LocalPathServices) => {
  const pageOf = async (url: string, ctx: ToolCtx) => {
    const target = localPageTarget(url)
    if (target === undefined) return undefined
    const policy = await cwdFor(paths, ctx)
    const resolved = await resolveFor(policy, target)
    if (!(await stat(resolved)).isFile())
      throw toolRefusal(`${resolved} is not a file.`, "Not a file")
    return {
      url: pathToFileURL(resolved).href,
      display: displayFor(policy, resolved),
      inside: insideUsableFolder(policy, resolved)
    }
  }
  return {
    requirement: async (url: string, ctx: ToolCtx): Promise<ServerApprovalPrompt | undefined> => {
      const page = await pageOf(url, ctx)
      return page === undefined || page.inside
        ? undefined
        : { preview: `Open ${page.display} in the browser`, data: { url: page.url } }
    },
    target: async (url: string, ctx: ToolCtx, waived: boolean): Promise<string> => {
      const page = await pageOf(url, ctx)
      if (page === undefined) return url
      const approved = ctx.approval?.data
      if (!page.inside && !waived && !(isOpenApproval(approved) && approved.url === page.url))
        throw toolRefusal(
          `${page.display} is no longer the file that was checked, so nothing was opened. Call browser_open again.`,
          "File changed"
        )
      return page.url
    }
  }
}

const actElement = (
  input: ActInput,
  ctx: { readonly run: ServerRunContext; readonly approval?: { readonly data?: JsonObject } }
): BrowserElement | undefined => {
  const nodeRef = input.target?.node_ref
  if (nodeRef === undefined) return undefined
  const carded = splitUiTarget(ctx.approval?.data).target
  return targetLabel(
    carded?.kind === UI_TARGET.element
      ? carded.label
      : ctx.run.browserObservations.describe(input.tab_ref, nodeRef)
  )
}

const actCardTitle = (input: ActInput, described: string | undefined): string =>
  input.username_target !== undefined && input.secret !== undefined
    ? "Fill username and saved secret?"
    : actApprovalTitle(input, targetLabel(described))

const OPEN_METADATA = browserWriteMeta({
  display_name: "Open browser",
  approval_preview: "Open a browser page.",
  approval_bypass: true,
  refuse_unattended: true,
  idempotent: false
})

export const browserTools = Effect.gen(function* () {
  const browser = yield* BrowserClient
  const artifacts = yield* ConversationArtifacts
  const procedures = yield* BrowserProcedures
  const local = localPages({
    spaces: yield* SpaceStore,
    sessions: yield* SessionQueries,
    runs: yield* RunQueries,
    rules: yield* PermissionRules,
    dataDir: (yield* DataRoot).dir
  })

  const tools: ReadonlyArray<ServerTool> = [
    defineServerTool({
      name: "browser_tabs",
      summary: "Lists the pages open in Arden’s browser.",
      discovery: { group: "web_browser" },
      description:
        "List browser tabs in this chat's shared browser, including refs, profiles, URLs, and selection state. Start here when a tab_ref, profile_ref, or current origin is unknown; use browser_snapshot to inspect page content.",
      parameters: EMPTY_PARAMS,
      metadata: browserReadMeta({
        display_name: "Browser tabs",
        approval_preview: "List browser tabs."
      }),
      execute: async (_input, ctx) =>
        browserOutput(await runBrowserForRun(browser, ctx, { type: "tabs" }, ctx.signal))
    }),
    defineServerTool({
      name: "browser_open",
      summary: "Opens a page in Arden’s browser.",
      discovery: { group: "web_browser" },
      description:
        "Open a URL in a new tab or navigate one exact tab in the shared browser. A local HTML file opens in a tab that stays in the file's folder; a file outside the Local folders asks the user first. New tabs use profile_ref (default default); current navigation requires tab_ref and keeps that tab's profile. Navigation invalidates prior snapshots; set read to interactive or text whenever you plan to inspect the page right away instead of following with browser_snapshot.",
      parameters: Schema.toStandardSchemaV1(OpenParametersSchema),
      metadata: OPEN_METADATA,
      site: (input) => webUrl(input.url)?.origin,
      approvalPrompt: (input) => {
        const origin = webUrl(input.url)?.origin
        return {
          preview: "Open a browser page.",
          ...(origin === undefined ? {} : { data: { origin } })
        }
      },
      approvalRequirement: (input, ctx) => local.requirement(input.url, ctx),
      execute: async (input, ctx, effects) => {
        const url = await local.target(
          input.url,
          ctx,
          waivesRequirement(ctx.run.approvalMode, OPEN_METADATA)
        )
        if (input.tab_ref !== undefined)
          ctx.run.browserObservations.forget(input.tab_ref, ctx.toolCallId)
        effects.unchanged()
        const after = afterSnapshotForRead(ctx, {
          tabRef: input.disposition === BROWSER_DISPOSITION.current ? input.tab_ref : undefined,
          read: input.read
        })
        const learning = await learningOption(procedures)
        const opened = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "open",
            url,
            disposition: input.disposition ?? BROWSER_DISPOSITION.new,
            ...(input.tab_ref === undefined ? {} : { tabRef: input.tab_ref }),
            profileRef: input.profile_ref ?? "default",
            ...(after === undefined ? {} : { after }),
            ...learning
          },
          ctx.signal
        )
        if (input.disposition !== BROWSER_DISPOSITION.current) {
          const tab = openedTab(opened)
          if (tab !== undefined) ctx.run.browserObservations.opened(tab)
        }
        return browserOutput(
          await withBrowserProcedures(
            procedures,
            await withPageRead(browser, ctx, opened, {
              tabRef: input.disposition === BROWSER_DISPOSITION.current ? input.tab_ref : undefined,
              read: input.read,
              captureLearning: learning.captureLearning
            })
          )
        )
      }
    }),
    defineServerTool({
      name: "browser_close",
      summary: "Closes a page in Arden’s browser.",
      discovery: { group: "web_browser" },
      description:
        "Close one exact browser tab in this chat's shared browser. Closing a tab this run opened needs no approval; any other tab asks the user first. Use browser_tabs first when the target ref is unclear.",
      parameters: params({
        tab_ref: TabRefSchema.annotate({
          description: "Exact tab ref from browser_tabs or browser_open."
        })
      }),
      metadata: browserWriteMeta({
        display_name: "Close browser tab",
        action: "write",
        approval_preview: "Close this browser tab.",
        destructive: true,
        default_approval: "ask",
        refuse_unattended: true,
        idempotent: true
      }),
      impact: (input, ctx) =>
        ctx.run.browserObservations.openedHere(input.tab_ref) ? INERT : OUTWARD,
      approvalPrompt: async (input) => ({
        preview: `Close browser tab ${input.tab_ref}`,
        data: { tab_ref: input.tab_ref }
      }),
      execute: async (input, ctx, effects) => {
        ctx.run.browserObservations.forget(input.tab_ref, ctx.toolCallId)
        return browserOutput(
          await runBrowserForRun(
            browser,
            ctx,
            { type: "close", tabRef: input.tab_ref },
            ctx.signal,
            { effects }
          )
        )
      }
    }),
    defineServerTool({
      name: "browser_snapshot",
      summary: "Reads what is on a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Read bounded page text or take an interactive snapshot with one-use @eN refs. Take an interactive snapshot before the first browser_act on a tab; each browser_act returns the next one. Each ends with a Snapshot ref, which the action built from it names. Use text for reading only. A wait, navigation, or action makes prior refs stale. Use browser_screenshot instead for visual evidence. To find something on a long page, set grep (a regular expression) to get only the matching lines with grep_context lines around them; refs it shows stay usable.",
      parameters: Schema.toStandardSchemaV1(SnapshotParametersSchema),
      metadata: browserReadMeta({
        display_name: "Inspect browser",
        approval_preview: "Inspect this browser tab."
      }),
      execute: async (input, ctx) => {
        const learning = await learningOption(procedures)
        const value = await readPage(
          browser,
          ctx,
          {
            tabRef: input.tab_ref,
            mode: input.mode ?? "interactive",
            scope: input.scope,
            depth: input.depth,
            maxChars: input.max_chars ?? (input.grep === undefined ? PAGE_TEXT_MAX_CHARS : 50_000)
          },
          {
            remember: input.grep === undefined,
            grep: input.grep === undefined ? undefined : input,
            captureLearning: learning.captureLearning
          }
        )
        if (input.grep === undefined)
          ctx.run.codeMode.scriptFields(ctx.toolCallId, () => bodyFields(value.result))
        return browserOutput(await withBrowserProcedures(procedures, value))
      }
    }),
    defineServerTool({
      name: "browser_screenshot",
      summary: "Takes a picture of a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Capture the visible part of one exact browser tab as PNG visual evidence and save a durable conversation artifact. For more of a long page, scroll with browser_act and capture again. Returns an image preview, saved file name, source URL, and capture time. Use artifact_export to copy it into project files; do not ask the user to save it manually. Use its one-use screenshot_ref with browser_pointer for visual click/drag. It does not authorize browser_act; take browser_snapshot for ref-based interaction.",
      parameters: Schema.toStandardSchemaV1(ScreenshotParametersSchema),
      metadata: browserReadMeta({
        display_name: "Browser screenshot",
        approval_preview: "Capture this browser tab."
      }),
      execute: async (input, ctx) =>
        preserveBrowserScreenshot({
          output: await runBrowserForRun(
            browser,
            ctx,
            { type: "screenshot", tabRef: input.tab_ref, annotated: input.annotated ?? false },
            ctx.signal
          ),
          artifacts,
          sessionId: ctx.run.sessionId,
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId,
          signal: ctx.signal,
          imageInput: ctx.run.imageInput
        })
    }),
    defineServerTool({
      name: "browser_act",
      summary: "Clicks, types and scrolls on a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Perform one browser action authorized by the latest interactive snapshot of the same tab. For two or more actions on the same page, prefer browser_steps instead. To enter a password, fill with secret (a name from browser_ask_secret), never value; when the page also shows the email or username field, pass username_target as well to fill both saved credentials atomically. A saved card is typed only by vault_checkout, never with value. The tab's profile and origin must still match; once an approved action begins, its snapshot is consumed even if execution fails. It returns the page after the action as a fresh interactive snapshot, which authorizes the next action; set snapshot to none only for a final action or right before browser_wait, never when you plan to inspect the page next. If the outcome is unknown, inspect before retrying.",
      parameters: Schema.toStandardSchemaV1(ActParametersSchema),
      impact: actImpact,
      site: (input) => input.origin,
      metadata: browserWriteMeta({
        display_name: "Use browser",
        approval_preview: "Perform this browser action.",
        default_approval: "ask",
        refuse_unattended: true,
        idempotent: false
      }),
      approvalPrompt: async (input, ctx) => {
        const state = ctx.run.browserObservations
        const nodeRef = input.target?.node_ref
        const described = nodeRef === undefined ? undefined : state.describe(input.tab_ref, nodeRef)
        const usernameNodeRef = input.username_target?.node_ref
        const usernameDescribed =
          usernameNodeRef === undefined ? undefined : state.describe(input.tab_ref, usernameNodeRef)
        const usernameName = targetLabel(usernameDescribed)?.name || undefined
        const passwordName =
          input.username_target !== undefined
            ? targetLabel(described)?.name || undefined
            : undefined
        return {
          presentation: approvalPresentation({
            title: actCardTitle(input, described),
            subject: new URL(input.origin).host,
            fields: [
              ["Username field", usernameName],
              ["Password field", passwordName],
              ["Saved secret", input.secret]
            ],
            body: withheldTextNotice(input)
          }),
          data: {
            tab_ref: input.tab_ref,
            profile_ref: input.profile_ref,
            origin: input.origin,
            action: input.action,
            ...(usernameName === undefined ? {} : { username_field: usernameName }),
            expected_revision: claimObservedRevision(
              state,
              input.tab_ref,
              input.snapshot_ref,
              ctx.toolCallId
            ),
            ...approvalTarget(input, described, undefined)
          }
        }
      },
      enrichApprovalCard: async (input, ctx, prompt) => {
        const nodeRef = input.target?.node_ref
        if (nodeRef === undefined) return prompt
        const expectedRevision = isActionApproval(prompt.data)
          ? prompt.data.expected_revision
          : undefined
        const seen = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "target",
            tabRef: input.tab_ref,
            nodeRef,
            ...(expectedRevision === undefined ? {} : { expectedRevision })
          },
          ctx.signal
        ).then(
          (output) => Option.getOrUndefined(decodeTargetSeen(output.data)),
          () => undefined
        )
        if (seen === undefined) return prompt
        const crop = seen.crop ?? undefined
        const near = seen.context ?? undefined
        const carded = splitUiTarget(prompt.data).target
        const described = carded?.kind === UI_TARGET.element ? carded.label : undefined
        const rawUsernameField = prompt.data?.["username_field"]
        const usernameName = typeof rawUsernameField === "string" ? rawUsernameField : undefined
        const passwordName =
          input.username_target !== undefined
            ? targetLabel(described)?.name || undefined
            : undefined
        return {
          ...prompt,
          presentation: approvalPresentation({
            title: actCardTitle(input, described),
            subject: new URL(input.origin).host,
            fields: [
              crop === undefined && near !== undefined && ["On the page", near],
              ["Username field", usernameName],
              ["Password field", passwordName],
              ["Saved secret", input.secret]
            ],
            body: withheldTextNotice(input),
            image: crop
          }),
          data: {
            ...prompt.data,
            ...approvalTarget(input, described, seen)
          }
        }
      },
      execute: async (input, ctx, effects) => {
        const element = actElement(input, ctx)
        const approved = ctx.approval?.data
        const approvedRevision =
          isActionApproval(approved) &&
          approved.tab_ref === input.tab_ref &&
          approved.profile_ref === input.profile_ref &&
          approved.origin === input.origin &&
          approved.action === input.action
            ? approved.expected_revision
            : undefined
        const expectedRevision =
          ctx.approval === undefined
            ? claimObservedRevision(
                ctx.run.browserObservations,
                input.tab_ref,
                input.snapshot_ref,
                ctx.toolCallId
              )
            : requireObservedRevision(approvedRevision)
        const target = toBrowserTarget(input.target)
        const usernameTarget = toBrowserTarget(input.username_target)
        const navigates = mayNavigate(input)
        const after = afterSnapshotForAction(ctx, {
          tabRef: input.tab_ref,
          after: input.snapshot,
          navigates
        })
        const learning = await learningOption(procedures)
        const acted = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "act",
            tabRef: input.tab_ref,
            profileRef: input.profile_ref,
            origin: input.origin,
            expectedRevision,
            action: input.action,
            ...(target === undefined ? {} : { target }),
            ...(usernameTarget === undefined ? {} : { usernameTarget }),
            ...(input.value === undefined ? {} : { value: input.value }),
            ...(input.secret === undefined ? {} : { secret: input.secret }),
            ...(input.values === undefined ? {} : { values: input.values }),
            ...(input.direction === undefined ? {} : { direction: input.direction }),
            ...(input.amount === undefined ? {} : { amount: input.amount }),
            ...(after === undefined ? {} : { after }),
            ...learning
          },
          ctx.signal,
          { effects, ...(element === undefined ? {} : { element }) }
        )
        return browserOutput(
          await withPageAfter(browser, ctx, acted, {
            tabRef: input.tab_ref,
            after: input.snapshot,
            navigates,
            captureLearning: learning.captureLearning
          })
        )
      }
    }),
    makeBrowserStepsTool(browser, procedures),
    defineServerTool({
      name: "browser_wait",
      summary: "Waits for a browser page to load, change, show something, or finish a download.",
      discovery: { group: "web_browser" },
      description:
        "Wait for one bounded condition on an exact browser tab: page load, URL, visible text, element, elapsed time, or a finished download. Except for download, waiting invalidates any prior action snapshot; set read to get the page in this call instead of a browser_snapshot. A download wait keeps refs and ignores read.",
      parameters: Schema.toStandardSchemaV1(WaitParametersSchema),
      metadata: browserReadMeta({
        display_name: "Wait for browser",
        approval_preview: "Wait for this browser condition."
      }),
      execute: async (input, ctx) => {
        const timeoutMs = input.timeout_ms ?? 30_000
        if (input.condition === BROWSER_WAIT_CONDITION.download)
          return browserOutput(
            await runBrowserForRun(
              browser,
              ctx,
              { type: "wait", tabRef: input.tab_ref, condition: "download", timeoutMs },
              ctx.signal
            )
          )
        if (input.value === undefined)
          throw toolRefusal(
            `browser_wait needs a value for condition ${input.condition}`,
            "Wait needs a value"
          )
        const after = afterSnapshotForRead(ctx, {
          tabRef: input.tab_ref,
          read: input.read,
          keepView: true
        })
        const learning = await learningOption(procedures)
        ctx.run.browserObservations.forget(input.tab_ref, ctx.toolCallId)
        const waited = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "wait",
            tabRef: input.tab_ref,
            condition: input.condition,
            value: input.value,
            timeoutMs,
            ...(after === undefined ? {} : { after }),
            ...learning
          },
          ctx.signal
        )
        return browserOutput(
          await withPageRead(browser, ctx, waited, {
            tabRef: input.tab_ref,
            read: input.read,
            captureLearning: learning.captureLearning
          })
        )
      }
    })
  ]
  return tools
})

const PointerPointSchema = Schema.Struct({
  x: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(1)),
  y: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(1))
})
const POINTER_ACTION_DESC = "click presses at point. drag presses at from and releases at to."
const POINTER_FIELDS = {
  tab_ref: TabRefSchema.annotate({
    description: "Exact tab ref that browser_screenshot captured."
  }),
  profile_ref: ProfileRefSchema.annotate({
    description: "Exact profile_ref for the screenshotted tab; it must still match at execution."
  }),
  origin: OriginSchema.annotate({
    description:
      "Exact current HTTP(S) origin, such as https://example.com, without a path. It must still match the tab at execution."
  }),
  screenshot_ref: strField(
    "One-use ref from the latest browser_screenshot of this tab. One screenshot permits one action.",
    1,
    128
  )
}
const PointerParametersSchema = Schema.Union([
  Schema.Struct({
    ...POINTER_FIELDS,
    action: Schema.Literal("click").annotate({ description: POINTER_ACTION_DESC }),
    point: PointerPointSchema.annotate({
      description:
        "Click position as fractions of the screenshot: x from left, y from top, each >=0 and <1. Used by click."
    })
  }),
  Schema.Struct({
    ...POINTER_FIELDS,
    action: Schema.Literal("drag").annotate({ description: POINTER_ACTION_DESC }),
    from: PointerPointSchema.annotate({
      description:
        "Drag start as fractions of the screenshot: x from left, y from top, each >=0 and <1. Used by drag."
    }),
    to: PointerPointSchema.annotate({
      description:
        "Drag end as fractions of the screenshot: x from left, y from top, each >=0 and <1. Used by drag."
    })
  })
]).check(Schema.makeFilter((input) => originIssues(input.origin)))

export const browserPointerTools: Effect.Effect<
  ReadonlyArray<ServerTool>,
  never,
  BrowserClient
> = Effect.gen(function* () {
  const browser = yield* BrowserClient
  return [
    defineServerTool({
      name: "browser_pointer",
      summary: "Clicks or drags a visual control on a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Click or drag visual controls that have no usable snapshot ref. First inspect browser_screenshot and copy its screenshot_ref, tab_ref, profile_ref and origin. Coordinates are fractions of the whole image: x from left, y from top, each >=0 and <1. One screenshot permits one action; capture again after navigation, scrolling, resizing, zoom, takeover or another action. Prefer browser_act for accessible controls. Inspect the result; never blindly repeat an uncertain action.",
      parameters: Schema.toStandardSchemaV1(PointerParametersSchema),
      metadata: browserWriteMeta({
        display_name: "Use visual browser control",
        approval_preview: "Click or drag on this browser screenshot.",
        default_approval: "ask",
        refuse_unattended: true,
        idempotent: false
      }),
      site: (input) => input.origin,
      approvalPrompt: async (input) => {
        const coords = JSON.stringify(
          input.action === BROWSER_POINTER_ACTION.click
            ? input.point
            : { from: input.from, to: input.to }
        )
        return {
          presentation: approvalPresentation({
            title: "Allow browser pointer action?",
            fields: [
              ["Action", input.action],
              [APPROVAL_FIELD_LABEL.site, input.origin],
              ["Profile", input.profile_ref],
              ["Tab", input.tab_ref],
              ["Screenshot", input.screenshot_ref],
              ["Coordinates", coords]
            ]
          }),
          data: {
            origin: input.origin,
            ...uiTargetData(
              pointTarget(`A ${input.action} on screenshot ${input.screenshot_ref} at ${coords}`)
            )
          }
        }
      },
      execute: async (input, ctx, effects) =>
        browserOutput(
          await runBrowserForRun(
            browser,
            ctx,
            {
              type: "pointer",
              tabRef: input.tab_ref,
              profileRef: input.profile_ref,
              origin: input.origin,
              screenshotRef: input.screenshot_ref,
              ...(input.action === BROWSER_POINTER_ACTION.click
                ? { action: BROWSER_POINTER_ACTION.click, point: input.point }
                : { action: BROWSER_POINTER_ACTION.drag, from: input.from, to: input.to })
            },
            ctx.signal,
            { effects }
          )
        )
    })
  ]
})

export const browserProcedureTools = Effect.gen(function* () {
  const procedures = yield* BrowserProcedures
  const store = yield* BrowserProcedureStore
  const browser = yield* BrowserClient
  return [
    defineServerTool({
      name: "browser_procedure",
      summary: "Runs saved browser steps and confirms their result.",
      discovery: { group: "web_browser_tasks" },
      description:
        "Run saved browser steps that browser_open or browser_snapshot listed for this tab. Supply this task's input values, never copied example values. It uses the same browser tools, approvals and current page; its independent read-back must confirm the result. If the steps do not fit or stop, it says so and you continue from the current page with browser_task or ordinary browser tools.",
      parameters: params({
        tab_ref: Schema.String.annotate({
          description:
            "Exact tab ref of the page where browser_open or browser_snapshot listed the procedure."
        }),
        procedure: Schema.String.annotate({
          description:
            "The procedure's name from the browser_procedures list from browser_open or browser_snapshot."
        }),
        input: Schema.Record(Schema.String, Schema.Json).annotate({
          description:
            "This task's values, keyed by the procedure's input names. Never copy example values."
        })
      }),
      metadata: readToolMeta({
        action: "execute",
        display_name: "Run saved browser steps",
        kind: "browser",
        source: "_browser",
        concurrency_group: "browser",
        destructive: false,
        code_mode: false,
        detached: true
      }),
      execute: async (input, ctx) => {
        const tab = await findBrowserTab(browser, ctx, input.tab_ref, ctx.signal)
        if (tab === undefined)
          throw toolRefusal(
            "The procedure's browser tab is unavailable.",
            "Browser tab unavailable"
          )
        const release = ctx.run.browserObservations.lease(input.tab_ref, ctx.toolCallId)
        if (release === undefined) throw toolFault("This tab is already being used.", "Tab in use")
        try {
          const result = await procedures.tryRun(
            {
              tab: input.tab_ref,
              url: tab.url,
              origin: tab.origin,
              profile: tab.profile,
              goal: "",
              values: "",
              procedureId: input.procedure,
              input: input.input
            },
            ctx
          )
          return (
            result ?? {
              result:
                "Saved steps did not fit or stopped. Read the current page and continue with ordinary browser tools; do not repeat a possible write without read-back.",
              preview: "Continue from the current page"
            }
          )
        } finally {
          release()
        }
      }
    }),
    defineServerTool({
      name: BROWSER_TOOL.procedureVerify,
      description:
        "Internal checkpoint in a saved browser procedure. After it, the rest of this procedure run may only read, to check the result. Only a recorded procedure can call it.",
      parameters: EMPTY_PARAMS,
      metadata: readToolMeta({
        display_name: "Verify browser result",
        kind: "browser",
        source: "_browser",
        destructive: false,
        internal_catalog: true,
        invocation_only: true
      }),
      execute: async (_input, ctx) => {
        if ((await runEffect(store.scope(ctx.run.runId, ctx.toolCallId))) === undefined)
          throw toolRefusal(
            "This checkpoint belongs to a saved browser procedure.",
            "Procedure required"
          )
        await runEffect(store.readOnly(ctx.run.runId, ctx.toolCallId))
        return { result: "Read-only verification started.", preview: "Verify the result" }
      }
    })
  ]
})
