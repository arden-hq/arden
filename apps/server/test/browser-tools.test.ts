import { createToolset, PauseRequested } from "@arden-hq/loop"
import { Effect, Exit, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"

import { ConversationArtifacts } from "../src/artifacts/conversation.js"
import { ManagedOutputs } from "../src/artifacts/managed-output/managed-output.js"
import { BrowserProcedures } from "../src/browser/procedures/service.js"
import {
  BROWSER_OPERATION,
  BrowserClient,
  BrowserClientError,
  type BrowserOutput,
  type BrowserRequest
} from "../src/browser/service.js"
import { DATA_LOCATION } from "../src/config/service.js"
import { CALL_IMPACT } from "../src/execution/impact.js"
import { StructuredCompletion } from "../src/models/structured-completion.js"
import { BrowserProcedureStoreError } from "../src/persistence/browser-procedures/store.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { dataRootLayer } from "../src/runtime/data-root.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import {
  ActParametersSchema,
  StepSchema,
  StepsParametersSchema
} from "../src/tools/browser-parameters.js"
import { learningOption, OUTCOME_UNKNOWN_PREVIEW } from "../src/tools/browser-support.js"
import {
  browserUploadTools,
  UploadFileRefSchema,
  UploadParametersSchema
} from "../src/tools/browser-upload.js"
import { browserTaskTools } from "../src/tools/browser-task.js"
import { browserTools } from "../src/tools/browser.js"
import { OUTPUT_SHAPES } from "../src/tools/code-mode-result.js"
import { stepsImpact } from "../src/tools/input-impact.js"
import { checkToolContract } from "../src/tools/tool-contract.js"
import { toolParametersJsonSchema } from "../src/tools/tool-json-schema.js"
import { gatePolicy, partialService, runAuthority, serverRunContext } from "./kit.js"

const SNAP_BODY = '- textbox "Email" [ref=e1]\n- button "Submit" [ref=e2]'

const embeddedPage = (url: string, text = SNAP_BODY) => ({
  result: text,
  data: {
    tab: { tab_ref: "tab-1", profile_ref: "default", url, loading: false },
    origin: new URL(url).origin,
    snapshot: { snapshot: text },
    procedure_learning: { eligible: true }
  }
})

const makeTools = async ({
  execute,
  learningEnabled = true
}: {
  readonly execute: (
    request: BrowserRequest
  ) => BrowserOutput | Effect.Effect<BrowserOutput, BrowserClientError>
  readonly learningEnabled?: boolean
}) => {
  const services = Layer.mergeAll(
    dataRootLayer({ kind: DATA_LOCATION.disk, databasePath: "/tmp/arden-browser-test/arden.db" }),
    Layer.succeed(
      BrowserClient,
      BrowserClient.of({
        execute: (request) => {
          const res = execute(request)
          return Effect.isEffect(res) ? res : Effect.succeed(res)
        }
      })
    ),
    Layer.succeed(
      BrowserProcedures,
      partialService<BrowserProcedures["Service"]>("BrowserProcedures", {
        discover: () => Effect.succeed([]),
        learningEnabled: () => Effect.succeed(learningEnabled)
      })
    ),
    Layer.succeed(
      ConversationArtifacts,
      partialService<ConversationArtifacts["Service"]>("ConversationArtifacts", {})
    ),
    Layer.succeed(ManagedOutputs, partialService<ManagedOutputs["Service"]>("ManagedOutputs", {})),
    Layer.succeed(
      TranscriptQueries,
      partialService<TranscriptQueries["Service"]>("TranscriptQueries", {})
    ),
    Layer.succeed(SpaceStore, partialService<SpaceStore["Service"]>("SpaceStore", {})),
    Layer.succeed(SessionQueries, partialService<SessionQueries["Service"]>("SessionQueries", {})),
    Layer.succeed(RunQueries, partialService<RunQueries["Service"]>("RunQueries", {})),
    Layer.succeed(
      PermissionRules,
      partialService<PermissionRules["Service"]>("PermissionRules", {})
    )
  )
  return Effect.runPromise(
    Effect.all([browserTools, browserUploadTools]).pipe(
      Effect.map(([core, upload]) => [...core, ...upload]),
      Effect.provide(services)
    )
  )
}

describe("browser tools single-IPC after and native browser_steps", () => {
  it("completes browser_open(read), browser_act, and browser_wait(read) in 1 IPC with after_page", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        if (req.operation.type === BROWSER_OPERATION.open) {
          return {
            result: "Opened https://example.com/form",
            preview: "Opened form",
            observation: {
              tabRef: "tab-1",
              revision: 1,
              targets: { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' }
            },
            data: {
              tab: {
                tab_ref: "tab-1",
                profile_ref: "default",
                url: "https://example.com/form",
                loading: false
              },
              after_page: embeddedPage("https://example.com/form"),
              procedure_learning: { eligible: true }
            }
          }
        }
        if (req.operation.type === BROWSER_OPERATION.act) {
          return {
            result: "Done",
            preview: "Done",
            observation: {
              tabRef: "tab-1",
              revision: 2,
              targets: { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' }
            },
            data: {
              tab: {
                tab_ref: "tab-1",
                profile_ref: "default",
                url: "https://example.com/form",
                loading: false
              },
              after_page: embeddedPage("https://example.com/form"),
              procedure_learning: { eligible: true }
            }
          }
        }
        return {
          result: "Waited",
          preview: "Waited",
          data: {
            tab: {
              tab_ref: "tab-1",
              profile_ref: "default",
              url: "https://example.com/form",
              loading: false
            },
            after_page: embeddedPage("https://example.com/form", "Plain page text"),
            procedure_learning: { eligible: true }
          }
        }
      }
    })
    const run = serverRunContext()
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const opened = await toolset.execute({
      name: "browser_open",
      args: { url: "https://example.com/form", read: "interactive" },
      toolCallId: "open-1"
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.operation).toMatchObject({
      type: "open",
      after: { mode: "interactive", settle: "load" }
    })
    expect(opened.content).toContain("Snapshot: snap-")
    const snap1 = run.browserObservations.latest("tab-1")?.ref
    expect(snap1).toMatch(/^snap-/)

    const filled = await toolset.execute({
      name: "browser_act",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        action: "fill",
        target: { node_ref: "@e1" },
        value: "ada@example.com",
        snapshot_ref: snap1
      },
      toolCallId: "act-1"
    })
    expect(calls).toHaveLength(2)
    expect(calls[1]?.operation).toMatchObject({
      type: "act",
      expectedRevision: 1,
      after: { mode: "interactive", settle: "none" }
    })
    expect(filled.content).toContain("Snapshot: snap-")
    const snap2 = run.browserObservations.latest("tab-1")?.ref
    expect(snap2).not.toBe(snap1)

    await toolset.execute({
      name: "browser_act",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        action: "click",
        target: { node_ref: "@e2" },
        snapshot_ref: snap2
      },
      toolCallId: "act-2"
    })
    expect(calls).toHaveLength(3)
    expect(calls[2]?.operation).toMatchObject({
      type: "act",
      expectedRevision: 2,
      after: { mode: "interactive", settle: "auto" }
    })

    const waited = await toolset.execute({
      name: "browser_wait",
      args: { tab_ref: "tab-1", condition: "text", value: "Saved", read: "text" },
      toolCallId: "wait-1"
    })
    expect(calls).toHaveLength(4)
    expect(calls[3]?.operation).toMatchObject({
      type: "wait",
      after: { mode: "text", settle: "load" }
    })
    expect(waited.content).toContain("Plain page text")
  })

  it("handles post-action page_error without throwing outcomeUnknown or issuing extra IPC", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        return {
          result: "Clicked Submit",
          preview: "Clicked",
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com/form" },
            page_error: "Tab navigated mid-snapshot",
            procedure_learning: { eligible: true }
          }
        }
      }
    })
    const run = serverRunContext()
    const snap = run.browserObservations.observe(
      "tab-1",
      3,
      { "@e2": 'button "Submit"' },
      "https://example.com/form"
    )
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const result = await toolset.execute({
      name: "browser_act",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        action: "click",
        target: { node_ref: "@e2" },
        snapshot_ref: snap
      },
      toolCallId: "act-err"
    })
    expect(calls).toHaveLength(1)
    expect(result.is_error).toBe(false)
    expect(result.content).toContain("The page could not be read.")
    expect(result.data).not.toHaveProperty("page_error")
    expect(run.browserObservations.latest("tab-1")).toBeUndefined()
  })

  it("passes captureLearning: false when procedure learning is disabled", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      learningEnabled: false,
      execute: (req) => {
        calls.push(req)
        return {
          result: "Snapshot",
          preview: "Snapshot",
          observation: { tabRef: "tab-1", revision: 1, targets: { "@e1": 'button "Go"' } },
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com" },
            origin: "https://example.com",
            snapshot: { snapshot: '- button "Go" [ref=e1]' }
          }
        }
      }
    })
    const run = serverRunContext()
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    await toolset.execute({
      name: "browser_snapshot",
      args: { tab_ref: "tab-1" },
      toolCallId: "snap-1"
    })
    expect(calls[0]?.operation).toMatchObject({ type: "snapshot", captureLearning: false })
  })

  it("caches tab owner across shared sessions and invalidates on invalid_tab_ref", async () => {
    const calls: Array<BrowserRequest> = []
    let ownerSession = "shared-a"
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        if (req.operation.type === BROWSER_OPERATION.tabs) {
          return {
            result: "tabs",
            preview: "1 browser tab",
            data: {
              tabs:
                req.sessionId === ownerSession
                  ? [
                      {
                        tab_ref: "tab-shared",
                        profile_ref: "default",
                        title: "Shared",
                        url: "https://example.com",
                        loading: false,
                        sleeping: false,
                        favicon_url: null,
                        selected: true,
                        ownership: "agent",
                        revision: 1,
                        session_ref: ownerSession
                      }
                    ]
                  : []
            }
          }
        }
        if (req.sessionId !== ownerSession) {
          return Effect.fail(
            new BrowserClientError({
              code: "invalid_tab_ref",
              message: "Tab moved",
              retryable: false,
              outcomeUnknown: false
            })
          )
        }
        return {
          result: "Snap",
          preview: "Snap",
          observation: { tabRef: "tab-shared", revision: 1, targets: {} },
          data: {
            tab: { tab_ref: "tab-shared", profile_ref: "default", url: "https://example.com" },
            origin: "https://example.com",
            snapshot: { snapshot: '- heading "Hi"' }
          }
        }
      }
    })
    const run = serverRunContext({
      sessionId: "owner-main",
      authority: runAuthority({
        reach: {
          capabilities: ["all"],
          resource_sessions: [
            { session_id: "shared-a", capabilities: ["browser"] },
            { session_id: "shared-b", capabilities: ["browser"] }
          ]
        }
      })
    })
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    await toolset.execute({
      name: "browser_snapshot",
      args: { tab_ref: "tab-shared" },
      toolCallId: "s-1"
    })
    const firstCallCount = calls.length
    expect(run.browserObservations.ownerOf("tab-shared")).toBe("shared-a")

    await toolset.execute({
      name: "browser_snapshot",
      args: { tab_ref: "tab-shared" },
      toolCallId: "s-2"
    })
    expect(calls.length).toBe(firstCallCount + 1)
    expect(calls.at(-1)).toMatchObject({
      sessionId: "shared-a",
      operation: { type: "snapshot", tabRef: "tab-shared" }
    })

    ownerSession = "shared-b"
    await toolset.execute({
      name: "browser_snapshot",
      args: { tab_ref: "tab-shared" },
      toolCallId: "s-3"
    })
    expect(run.browserObservations.ownerOf("tab-shared")).toBe("shared-b")
    expect(calls.at(-1)).toMatchObject({
      sessionId: "shared-b",
      operation: { type: "snapshot", tabRef: "tab-shared" }
    })
  })

  it("validates StepSchema cross-field checks, excludes secret, and classifies batch impact", () => {
    expect(Schema.is(StepSchema)({ action: "click" })).toBe(false)
    expect(Schema.is(StepSchema)({ action: "fill", target: { node_ref: "@e1" } })).toBe(false)
    expect(
      Schema.is(StepSchema)({ action: "fill", target: { node_ref: "@e1" }, secret: "pw" })
    ).toBe(false)
    expect(
      Schema.is(StepSchema)({ action: "scroll", target: { node_ref: "@e1" }, direction: "down" })
    ).toBe(false)
    expect(Schema.is(StepSchema)({ action: "click", target: { node_ref: "@e1" } })).toBe(true)

    const base = {
      tab_ref: "tab-1",
      profile_ref: "default",
      origin: "https://example.com",
      snapshot_ref: "snap-000000000001"
    }
    const inert = Schema.decodeUnknownSync(StepsParametersSchema)({
      ...base,
      steps: [
        { action: "scroll", direction: "down" },
        { action: "hover", target: { node_ref: "@e1" } }
      ]
    })
    expect(stepsImpact(inert).kind).toBe(CALL_IMPACT.inert)

    const contained = Schema.decodeUnknownSync(StepsParametersSchema)({
      ...base,
      steps: [
        { action: "fill", target: { node_ref: "@e1" }, value: "Ada" },
        { action: "check", target: { node_ref: "@e2" } }
      ]
    })
    expect(stepsImpact(contained).kind).toBe(CALL_IMPACT.contained)

    const outward = Schema.decodeUnknownSync(StepsParametersSchema)({
      ...base,
      steps: [
        { action: "fill", target: { node_ref: "@e1" }, value: "Ada" },
        { action: "click", target: { node_ref: "@e2" } }
      ]
    })
    expect(stepsImpact(outward).kind).toBe(CALL_IMPACT.outward)
  })

  it("runs browser_steps in 1 IPC, reports partial completion with fresh snapshot, and defers target crop", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        if (req.operation.type === BROWSER_OPERATION.target) {
          return {
            result: "Target",
            preview: "Target",
            data: {
              context: "Submit form section",
              crop: { src: "data:image/png;base64,AA==", width: 100, height: 40 }
            }
          }
        }
        return {
          result: "Stopped at step 2 of 3 (navigated)",
          preview: "Stopped at step 2",
          observation: {
            tabRef: "tab-1",
            revision: 9,
            targets: { "@e10": 'button "Confirm"' }
          },
          data: {
            tab: {
              tab_ref: "tab-1",
              profile_ref: "default",
              url: "https://example.com/confirm",
              loading: false
            },
            completed_steps: 1,
            total_steps: 3,
            stopped_reason: "navigated",
            failed_step: 2,
            failed_error: "Page navigated before step 2",
            after_page: embeddedPage("https://example.com/confirm", '- button "Confirm" [ref=e10]'),
            procedure_learning: { eligible: true }
          }
        }
      }
    })
    const run = serverRunContext()
    const snap = run.browserObservations.observe(
      "tab-1",
      8,
      { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' },
      "https://example.com/form"
    )
    const reviewed: Array<string> = []
    const safeToolset = createToolset(tools, {
      toJsonSchema: toolParametersJsonSchema,
      approvalGate: makeApprovalGate({
        review: async (input) => {
          reviewed.push(input.name)
          return { verdict: "allow", reason: "Matches form fill" }
        },
        policy: gatePolicy("safe")
      })
    })(run)

    const partial = await safeToolset.execute({
      name: "browser_steps",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        snapshot_ref: snap,
        snapshot: "none",
        steps: [
          { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
          { action: "click", target: { node_ref: "@e2" } },
          { action: "scroll", direction: "down" }
        ]
      },
      toolCallId: "steps-1"
    })
    expect(reviewed).toEqual(["browser_steps"])
    expect(calls.map((call) => call.operation.type)).toEqual(["steps"])
    expect(partial.content).toContain("navigated")
    expect(partial.content).toContain("Page navigated before step 2")
    expect(partial.content).toContain("Snapshot: snap-")
    expect(partial.data).toMatchObject({
      completed_steps: 1,
      total_steps: 3,
      stopped_reason: "navigated",
      failed_step: 2
    })

    const nextSnap = run.browserObservations.latest("tab-1")?.ref
    expect(nextSnap).toBeDefined()
    const askToolset = createToolset(tools, {
      toJsonSchema: toolParametersJsonSchema,
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "ask", why: { kind: "judged", reason: "Check first" } }),
        policy: gatePolicy("safe")
      })
    })(run)
    await expect(
      askToolset.execute({
        name: "browser_steps",
        args: {
          tab_ref: "tab-1",
          profile_ref: "default",
          origin: "https://example.com",
          snapshot_ref: nextSnap,
          steps: [{ action: "click", target: { node_ref: "@e10" } }]
        },
        toolCallId: "steps-2"
      })
    ).rejects.toBeInstanceOf(PauseRequested)
    expect(calls.map((call) => call.operation.type)).toEqual(["steps", "target"])
  })

  it("decodes bare string paths in UploadParametersSchema and passes checkToolContract", async () => {
    expect(Schema.decodeUnknownSync(UploadFileRefSchema)("/tmp/resume.pdf")).toEqual({
      path: "/tmp/resume.pdf"
    })
    expect(Schema.decodeUnknownSync(UploadFileRefSchema)({ path: "/tmp/a.pdf" })).toEqual({
      path: "/tmp/a.pdf"
    })
    expect(Schema.decodeUnknownSync(UploadFileRefSchema)({ artifact_ref: "doc.pdf" })).toEqual({
      artifact_ref: "doc.pdf"
    })
    expect(Schema.decodeUnknownSync(UploadFileRefSchema)({ attachment: 2 })).toEqual({
      attachment: 2
    })
    const decoded = Schema.decodeUnknownSync(UploadParametersSchema)({
      tab_ref: "tab-1",
      profile_ref: "default",
      origin: "https://example.com",
      node_ref: "e3",
      files: ["/tmp/resume.pdf", { attachment: 1 }],
      snapshot_ref: "snap-000000000001"
    })
    expect(decoded.files).toEqual([{ path: "/tmp/resume.pdf" }, { attachment: 1 }])

    const tools = await makeTools({
      execute: () => ({ result: "ok", preview: "ok" })
    })
    const taskTools = await Effect.runPromise(
      browserTaskTools.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              BrowserClient,
              partialService<BrowserClient["Service"]>("BrowserClient", {})
            ),
            Layer.succeed(
              StructuredCompletion,
              partialService<StructuredCompletion["Service"]>("StructuredCompletion", {})
            ),
            Layer.succeed(
              BrowserProcedures,
              partialService<BrowserProcedures["Service"]>("BrowserProcedures", {})
            )
          )
        )
      )
    )
    const contractExit = Effect.runSyncExit(checkToolContract([...tools, ...taskTools]))
    const browserProblems = Exit.isSuccess(contractExit)
      ? []
      : String(contractExit.cause)
          .split("\n")
          .filter(
            (line) => line.startsWith("browser_") || line.startsWith("INPUT_SOURCES.browser_")
          )
    expect(browserProblems).toEqual([])
    expect(OUTPUT_SHAPES["browser_steps"]).toContain("completed_steps")
  })

  it("drops stale scope/depth across navigation after claimObservedRevision and never sends empty previousUrl", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        return {
          result: "Done",
          preview: "Done",
          observation: {
            tabRef: "tab-1",
            revision: 11,
            targets: { "@e5": 'button "Open"' }
          },
          data: {
            tab: {
              tab_ref: "tab-1",
              profile_ref: "default",
              url: "https://example.com/dashboard",
              loading: false
            },
            after_page: embeddedPage("https://example.com/dashboard", '- button "Open" [ref=e5]'),
            procedure_learning: { eligible: true }
          }
        }
      }
    })
    const run = serverRunContext()
    run.browserObservations.remember("tab-1", {
      url: "https://example.com/login",
      scope: "#login",
      depth: 2,
      maxChars: 16_000
    })
    const dashSnap = run.browserObservations.observe(
      "tab-1",
      10,
      { "@e5": 'button "Open"' },
      "https://example.com/dashboard"
    )
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    await toolset.execute({
      name: "browser_act",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        action: "click",
        target: { node_ref: "@e5" },
        snapshot_ref: dashSnap
      },
      toolCallId: "act-nav"
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.operation).toMatchObject({
      type: "act",
      after: { mode: "interactive", maxChars: 16_000, settle: "auto" }
    })
    const sentAfter =
      calls[0]?.operation.type === BROWSER_OPERATION.act ? calls[0].operation.after : undefined
    expect(sentAfter?.scope).toBeUndefined()
    expect(sentAfter?.depth).toBeUndefined()
    expect(sentAfter?.previousUrl).toBeUndefined()

    run.browserObservations.remember("tab-1", {
      url: "",
      scope: "#empty",
      depth: 2,
      maxChars: 16_000
    })
    const emptySnap = run.browserObservations.observe("tab-1", 12, { "@e5": 'button "Open"' }, "")
    await toolset.execute({
      name: "browser_act",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        action: "click",
        target: { node_ref: "@e5" },
        snapshot_ref: emptySnap
      },
      toolCallId: "act-empty"
    })
    const emptyAfter =
      calls[1]?.operation.type === BROWSER_OPERATION.act ? calls[1].operation.after : undefined
    expect(emptyAfter?.previousUrl).toBeUndefined()
  })

  it("verifies approved actions sequence on browser_steps resume", async () => {
    const calls: Array<BrowserRequest> = []
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req)
        return {
          result: "Completed 2 of 2 steps.",
          preview: "Done",
          observation: { tabRef: "tab-1", revision: 6, targets: {} },
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com" },
            completed_steps: 2,
            total_steps: 2,
            after_page: embeddedPage("https://example.com"),
            procedure_learning: { eligible: true }
          }
        }
      }
    })
    const run = serverRunContext()
    const snap = run.browserObservations.observe(
      "tab-1",
      5,
      { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' },
      "https://example.com"
    )
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    await expect(
      toolset.execute({
        name: "browser_steps",
        args: {
          tab_ref: "tab-1",
          profile_ref: "default",
          origin: "https://example.com",
          snapshot_ref: snap,
          steps: [
            { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
            { action: "click", target: { node_ref: "@e2" } }
          ]
        },
        toolCallId: "steps-mismatch",
        approval: {
          approved: true,
          feedback: null,
          data: {
            tab_ref: "tab-1",
            profile_ref: "default",
            origin: "https://example.com",
            step_count: 2,
            actions: ["fill", "hover"],
            expected_revision: 5
          }
        }
      })
    ).rejects.toThrow("Take a fresh interactive snapshot of this tab before acting")
    expect(calls).toHaveLength(0)

    const matched = await toolset.execute({
      name: "browser_steps",
      args: {
        tab_ref: "tab-1",
        profile_ref: "default",
        origin: "https://example.com",
        snapshot_ref: snap,
        steps: [
          { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
          { action: "click", target: { node_ref: "@e2" } }
        ]
      },
      toolCallId: "steps-matched",
      approval: {
        approved: true,
        feedback: null,
        data: {
          tab_ref: "tab-1",
          profile_ref: "default",
          origin: "https://example.com",
          step_count: 2,
          actions: ["fill", "click"],
          expected_revision: 5
        }
      }
    })
    expect(matched.is_error).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it("binds deferred approval crops to expectedRevision, omits stale crops, and handles atomic username_target + outcome_unknown", async () => {
    const scope = { tab_ref: "tab-1", profile_ref: "default", origin: "https://example.com" }
    const base = { ...scope, snapshot_ref: "snap-000000000001" }
    const invalidCreds = [
      {
        action: "fill",
        target: { node_ref: "@e2" },
        username_target: { node_ref: "@e1" },
        value: "x"
      },
      {
        action: "click",
        target: { node_ref: "@e2" },
        username_target: { node_ref: "@e1" },
        secret: "login"
      },
      {
        action: "fill",
        target: { node_ref: "@e2" },
        username_target: { kind: "label", value: "Email" },
        secret: "login"
      }
    ]
    for (const candidate of invalidCreds)
      expect(Schema.is(ActParametersSchema)({ ...base, ...candidate })).toBe(false)
    expect(
      Schema.is(ActParametersSchema)({
        ...base,
        action: "fill",
        target: { node_ref: "@e2" },
        username_target: { node_ref: "@e1" },
        secret: "login"
      })
    ).toBe(true)

    const calls: Array<BrowserRequest["operation"]> = []
    let failStale = false
    const tools = await makeTools({
      execute: (req) => {
        calls.push(req.operation)
        if (req.operation.type === BROWSER_OPERATION.target) {
          if (failStale)
            return Effect.fail(
              new BrowserClientError({
                code: "stale_browser_snapshot",
                message: "Page revision moved",
                retryable: true,
                outcomeUnknown: false
              })
            )
          return {
            result: "Target",
            preview: "Target",
            data: {
              context: "Submit",
              crop: { src: "data:image/png;base64,AA==", width: 100, height: 40 }
            }
          }
        }
        if (req.operation.type === BROWSER_OPERATION.steps) {
          return {
            result: "Step 2 timed out after dispatch",
            preview: "Stopped at step 2",
            observation: { tabRef: "tab-1", revision: 31, targets: { "@e2": 'button "Submit"' } },
            data: {
              tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com/form" },
              completed_steps: 1,
              total_steps: 2,
              stopped_reason: "outcome_unknown",
              outcome_unknown: true,
              failed_step: 2,
              after_page: embeddedPage("https://example.com/form"),
              procedure_learning: { eligible: true }
            }
          }
        }
        return {
          result: "Filled credentials",
          preview: "Filled",
          observation: { tabRef: "tab-1", revision: 21, targets: { "@e3": 'button "Sign in"' } },
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com/login" },
            after_page: embeddedPage("https://example.com/login", '- button "Sign in" [ref=e3]'),
            procedure_learning: { eligible: false }
          }
        }
      }
    })
    const run = serverRunContext()
    const askToolset = createToolset(tools, {
      toJsonSchema: toolParametersJsonSchema,
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "ask", why: { kind: "judged", reason: "Check first" } }),
        policy: gatePolicy("ask")
      })
    })(run)
    const snap1 = run.browserObservations.observe(
      "tab-1",
      14,
      { "@e1": 'textbox "Email"', "@e2": 'textbox "Password"' },
      "https://example.com/login"
    )
    const credArgs = {
      ...scope,
      action: "fill",
      target: { node_ref: "@e2" },
      username_target: { node_ref: "@e1" },
      secret: "login",
      snapshot_ref: snap1
    }
    const actPause = await askToolset
      .execute({ name: "browser_act", args: credArgs, toolCallId: "act-crop-ok" })
      .catch((cause: unknown) => cause)
    expect(actPause).toBeInstanceOf(PauseRequested)
    expect(calls[0]).toEqual({
      type: "target",
      tabRef: "tab-1",
      nodeRef: "@e2",
      expectedRevision: 14
    })
    if (actPause instanceof PauseRequested) {
      expect(actPause.presentation?.title).toBe("Fill username and saved secret?")
      expect(actPause.presentation?.fields).toEqual([
        { label: "Username field", value: "Email" },
        { label: "Password field", value: "Password" },
        { label: "Saved secret", value: "login" }
      ])
    }
    const approvedData = actPause instanceof PauseRequested ? actPause.data : undefined
    const executed = await askToolset.execute({
      name: "browser_act",
      args: credArgs,
      toolCallId: "act-cred-run",
      approval: {
        approved: true,
        feedback: null,
        ...(approvedData === undefined ? {} : { data: approvedData })
      }
    })
    expect(executed.is_error).toBe(false)
    expect(calls[1]).toMatchObject({
      type: "act",
      action: "fill",
      secret: "login",
      target: { nodeRef: "@e2", exact: false },
      usernameTarget: { nodeRef: "@e1", exact: false }
    })

    failStale = true
    const snap2 = run.browserObservations.observe(
      "tab-1",
      15,
      { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' },
      "https://example.com/form"
    )
    const stalePause = await askToolset
      .execute({
        name: "browser_steps",
        args: {
          ...scope,
          snapshot_ref: snap2,
          steps: [{ action: "click", target: { node_ref: "@e2" } }]
        },
        toolCallId: "steps-crop-stale"
      })
      .catch((cause: unknown) => cause)
    expect(stalePause).toBeInstanceOf(PauseRequested)
    expect(calls[2]).toEqual({
      type: "target",
      tabRef: "tab-1",
      nodeRef: "@e2",
      expectedRevision: 15
    })
    if (stalePause instanceof PauseRequested) expect(stalePause.presentation?.image).toBeUndefined()

    const snap3 = run.browserObservations.observe(
      "tab-1",
      30,
      { "@e1": 'textbox "Email"', "@e2": 'button "Submit"' },
      "https://example.com/form"
    )
    const unknownRes = await createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(
      run
    ).execute({
      name: "browser_steps",
      args: {
        ...scope,
        snapshot_ref: snap3,
        steps: [
          { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
          { action: "click", target: { node_ref: "@e2" } }
        ]
      },
      toolCallId: "steps-unknown"
    })
    expect(unknownRes.preview).toBe(OUTCOME_UNKNOWN_PREVIEW)
    expect(unknownRes.content).toContain("Step 2 was dispatched with an unknown outcome")
    expect(unknownRes.content).toContain("Do not repeat it blindly")
    expect(unknownRes.data).toMatchObject({ outcome_unknown: true, retryable: false })

    const failingProcedures = partialService<BrowserProcedures["Service"]>("BrowserProcedures", {
      learningEnabled: () =>
        Effect.fail(
          new BrowserProcedureStoreError({ message: "db down", cause: new Error("db down") })
        )
    })
    expect(await learningOption(failingProcedures)).toEqual({ captureLearning: false })
  })
})
