import { errorMessage } from "@arden-hq/std/errors"
import { createToolset } from "@arden-hq/loop"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"

import { BrowserProcedures } from "../src/browser/procedures/service.js"
import {
  BROWSER_OPERATION,
  BrowserClient,
  type BrowserOutput,
  type BrowserRequest
} from "../src/browser/service.js"
import { capReasoningEffort } from "../src/models/side-call.js"
import {
  StructuredCompletion,
  type ToolCompletionInput
} from "../src/models/structured-completion.js"
import { browserTaskTools } from "../src/tools/browser-task.js"
import { toolParametersJsonSchema } from "../src/tools/tool-json-schema.js"
import { partialService, serverRunContext } from "./kit.js"

const tabResponse = (url = "https://example.com/apply", revision = 1): BrowserOutput => ({
  result: `- tab-1 — Apply — ${url}`,
  preview: "1 browser tab",
  data: {
    tabs: [
      {
        tab_ref: "tab-1",
        profile_ref: "default",
        title: "Apply",
        url,
        loading: false,
        sleeping: false,
        favicon_url: null,
        selected: true,
        ownership: "agent",
        revision,
        session_ref: null
      }
    ]
  }
})

const makeTaskTool = async ({
  browserExecute,
  runTool
}: {
  readonly browserExecute: (req: BrowserRequest) => BrowserOutput
  readonly runTool: (input: ToolCompletionInput<never>) => Effect.Effect<unknown>
}) =>
  Effect.runPromise(
    browserTaskTools.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            BrowserClient,
            BrowserClient.of({ execute: (req) => Effect.succeed(browserExecute(req)) })
          ),
          Layer.succeed(
            StructuredCompletion,
            partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
              runTool: runTool as StructuredCompletion["Service"]["runTool"]
            })
          ),
          Layer.succeed(
            BrowserProcedures,
            partialService<BrowserProcedures["Service"]>("BrowserProcedures", {
              tryRun: async () => undefined,
              spent: () => Effect.succeed(0),
              learningEnabled: () => Effect.succeed(true)
            })
          )
        )
      )
    )
  )

describe("browser_task overhaul", () => {
  it("pre-seeds Turn 1 from cached snapshot text, passes cacheScope + low effort, and skips trailing snapshot IPC", async () => {
    const ipcCalls: Array<BrowserRequest["operation"]["type"]> = []
    let seenInput: ToolCompletionInput<never> | undefined
    const tools = await makeTaskTool({
      browserExecute: (req) => {
        ipcCalls.push(req.operation.type)
        if (req.operation.type === BROWSER_OPERATION.tabs) return tabResponse()
        throw new Error(`Unexpected IPC: ${req.operation.type}`)
      },
      runTool: (input) => {
        seenInput = input
        return Effect.succeed({ status: "done", report: "Already complete." })
      }
    })
    expect(tools[0]?.meta.concurrency_group).toBe("browser")

    const run = serverRunContext({
      sessionId: "sess-cache",
      modelUsage: {
        admit: async () => undefined,
        record: async () => undefined
      }
    })
    const ref = run.browserObservations.observe(
      "tab-1",
      1,
      { "@e1": 'textbox "Name"' },
      "https://example.com/apply"
    )
    run.browserObservations.setText(
      "tab-1",
      ref,
      `- textbox "Name" [ref=e1]\n\nTab: tab-1\nProfile: default\nOrigin: https://example.com\nSnapshot: ${ref}`,
      {
        data: { snapshot_ref: ref, procedure_learning: { eligible: true } },
        scoped: false,
        truncated: false
      }
    )
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const result = await toolset.execute({
      name: "browser_task",
      args: { tab_ref: "tab-1", goal: "Check the form" },
      toolCallId: "task-1"
    })
    expect(ipcCalls).toEqual(["tabs"])
    expect(seenInput?.role).toBe("background")
    expect(seenInput?.cacheScope).toBe("browser-task:sess-cache")
    expect(seenInput?.maxReasoningEffort).toBe("low")
    expect(seenInput?.user).toContain(`Current page:\n- textbox "Name" [ref=e1]`)
    expect(seenInput?.user).toContain(`Snapshot: ${ref}`)
    expect(result.content).toContain(`Snapshot: ${ref}`)
  })

  it("takes 1 server-side snapshot before Turn 1 when none is cached, routes browser_steps directly, and validates every step with refusalOf", async () => {
    const ipcCalls: Array<BrowserRequest["operation"]["type"]> = []
    const nestedCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = []
    let refusalMessage = ""
    let workerResult = ""

    const tools = await makeTaskTool({
      browserExecute: (req) => {
        ipcCalls.push(req.operation.type)
        if (req.operation.type === BROWSER_OPERATION.tabs) return tabResponse()
        return {
          result: "Snapshot",
          preview: "Snapshot",
          observation: {
            tabRef: "tab-1",
            revision: 4,
            targets: { "@e1": 'textbox "Email"', "@e2": 'button "Next"' }
          },
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com/apply" },
            origin: "https://example.com",
            snapshot: { snapshot: '- textbox "Email" [ref=e1]\n- button "Next" [ref=e2]' },
            procedure_learning: { eligible: true }
          }
        }
      },
      runTool: (input) =>
        Effect.promise(async () => {
          const stepsTool = input.steps?.tools.find((t) => t.definition.name === "browser_steps")
          if (stepsTool === undefined) throw new Error("Expected browser_steps in worker tools")
          const snapRef = /Snapshot: (snap-[0-9a-f]{12})/.exec(input.user)?.[1]
          if (snapRef === undefined) throw new Error("Expected pre-seeded Snapshot ref")
          const bad = await stepsTool
            .execute(
              {
                tab_ref: "tab-1",
                profile_ref: "default",
                origin: "https://example.com",
                snapshot_ref: snapRef,
                steps: [
                  { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
                  { action: "fill", target: { node_ref: "@e1" }, value: "unprovided-secret-value" }
                ]
              },
              {
                toolCallId: "w-1",
                signal: new AbortController().signal,
                messages: [],
                run: undefined
              }
            )
            .catch(errorMessage)
          refusalMessage = typeof bad === "string" ? bad : ""

          const good = await stepsTool.execute(
            {
              tab_ref: "tab-1",
              profile_ref: "default",
              origin: "https://example.com",
              snapshot_ref: snapRef,
              steps: [
                { action: "fill", target: { node_ref: "@e1" }, value: "ada@example.com" },
                { action: "click", target: { node_ref: "@e2" } }
              ]
            },
            {
              toolCallId: "w-2",
              signal: new AbortController().signal,
              messages: [],
              run: undefined
            }
          )
          workerResult = good.content
          return { status: "done", report: "Filled email and clicked Next." }
        })
    })

    const run = serverRunContext({
      modelUsage: {
        admit: async () => undefined,
        record: async () => undefined
      },
      codeMode: {
        call: async (req) => {
          nestedCalls.push({ name: req.name, args: req.args })
          const nextRef = run.browserObservations.observe(
            "tab-1",
            5,
            { "@e3": 'button "Finish"' },
            "https://example.com/step-2"
          )
          const pageText = `- button "Finish" [ref=e3]\n\nTab: tab-1\nProfile: default\nOrigin: https://example.com\nSnapshot: ${nextRef}`
          run.browserObservations.setText("tab-1", nextRef, pageText, {
            data: { snapshot_ref: nextRef, procedure_learning: { eligible: true } },
            scoped: false,
            truncated: false
          })
          return {
            content: `Completed 2 of 2 steps.\n\nPage after the action:\n${pageText}`,
            preview: "Done",
            data: null
          }
        },
        changesState: () => true,
        describe: () => undefined,
        scriptFields: () => undefined
      }
    })
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const result = await toolset.execute({
      name: "browser_task",
      args: {
        tab_ref: "tab-1",
        goal: "Fill email and click Next",
        values: "Email: ada@example.com"
      },
      toolCallId: "task-2"
    })
    expect(ipcCalls).toEqual(["tabs", "snapshot"])
    expect(refusalMessage).toContain("not among the values given")
    expect(nestedCalls).toHaveLength(1)
    expect(nestedCalls[0]?.name).toBe("browser_steps")
    expect(nestedCalls[0]?.args).toMatchObject({ snapshot: { max_chars: 8_000 } })
    expect(workerResult).toContain("Completed 2 of 2 steps.")
    expect(result.content).toContain("Browser task done after 2 browser calls (Tab: tab-1).")
    expect(result.content).toContain('- button "Finish" [ref=e3]')
  })

  it("caps reasoning effort cleanly across declared effort sets", () => {
    expect(
      capReasoningEffort({ assigned: "medium", cap: "low", declared: ["low", "medium", "high"] })
    ).toBe("low")
    expect(
      capReasoningEffort({ assigned: "none", cap: "low", declared: ["none", "low", "medium"] })
    ).toBe("none")
    expect(
      capReasoningEffort({ assigned: "high", cap: "low", declared: ["none", "minimal", "medium"] })
    ).toBe("minimal")
    expect(
      capReasoningEffort({ assigned: "medium", cap: "low", declared: ["medium", "high"] })
    ).toBe("medium")
    expect(capReasoningEffort({ assigned: undefined, cap: "low", declared: [] })).toBeUndefined()
  })

  it("refreshes Turn 1 snapshot on revision mismatch and falls through to withPageAfter on truncated trailing snapshot", async () => {
    const ipcCalls: Array<BrowserRequest["operation"]["type"]> = []
    let seenUser = ""
    let snapshotCount = 0
    const tools = await makeTaskTool({
      browserExecute: (req) => {
        ipcCalls.push(req.operation.type)
        if (req.operation.type === BROWSER_OPERATION.tabs)
          return tabResponse("https://example.com/apply", 7)
        snapshotCount += 1
        return {
          result: "Snapshot",
          preview: "Snapshot",
          observation: {
            tabRef: "tab-1",
            revision: 7 + snapshotCount,
            targets: { "@e9": 'button "Fresh"' }
          },
          data: {
            tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com/apply" },
            origin: "https://example.com",
            snapshot:
              snapshotCount === 1
                ? { snapshot: '- button "Fresh" [ref=e9]', truncated: true }
                : { snapshot: '- button "Full page" [ref=e9]', truncated: false },
            procedure_learning: { eligible: true }
          }
        }
      },
      runTool: (input) => {
        seenUser = input.user
        return Effect.succeed({ status: "done", report: "Checked." })
      }
    })
    const run = serverRunContext({
      modelUsage: {
        admit: async () => undefined,
        record: async () => undefined
      }
    })
    const staleRef = run.browserObservations.observe(
      "tab-1",
      1,
      { "@e1": 'textbox "Stale"' },
      "https://example.com/apply"
    )
    run.browserObservations.setText(
      "tab-1",
      staleRef,
      `- textbox "Stale" [ref=e1]\nSnapshot: ${staleRef}`,
      {
        data: { snapshot_ref: staleRef, procedure_learning: { eligible: true } },
        scoped: false,
        truncated: false
      }
    )
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const result = await toolset.execute({
      name: "browser_task",
      args: { tab_ref: "tab-1", goal: "Check page" },
      toolCallId: "task-stale"
    })
    expect(ipcCalls).toEqual(["tabs", "snapshot", "snapshot"])
    expect(seenUser).toContain('- button "Fresh" [ref=e9]')
    expect(seenUser).not.toContain(staleRef)
    expect(result.content).toContain('- button "Full page" [ref=e9]')
  })

  it("opens a new tab from url on the Background model, allows read-only cross-origin browsing, and blocks file URLs or cross-origin sensitive input", async () => {
    const ipcOps: Array<BrowserRequest["operation"]> = []
    const nestedCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = []
    let seenRole: unknown
    let localFileRefusal = ""
    let crossOriginOpenResult = ""
    let crossOriginFillRefusal = ""

    const tools = await makeTaskTool({
      browserExecute: (req) => {
        ipcOps.push(req.operation)
        if (req.operation.type === BROWSER_OPERATION.open) {
          return {
            result: `Opened ${req.operation.url}\nTab: tab-new\nTitle: Search`,
            preview: "Opened Search",
            observation: {
              tabRef: "tab-new",
              revision: 2,
              targets: { "@e1": 'link "Docs"' }
            },
            data: {
              tab: {
                tab_ref: "tab-new",
                profile_ref: "default",
                url: req.operation.url,
                revision: 2
              },
              after_page: {
                result: "Snapshot",
                data: {
                  tab: {
                    tab_ref: "tab-new",
                    profile_ref: "default",
                    url: req.operation.url,
                    revision: 2
                  },
                  origin: "https://x.com",
                  snapshot: { snapshot: '- link "Docs" [ref=e1]' },
                  procedure_learning: { eligible: true }
                }
              },
              procedure_learning: { eligible: true }
            }
          }
        }
        throw new Error(`Unexpected IPC: ${req.operation.type}`)
      },
      runTool: (input) =>
        Effect.promise(async () => {
          seenRole = input.role
          const openTool = input.steps?.tools.find((t) => t.definition.name === "browser_open")
          const actTool = input.steps?.tools.find((t) => t.definition.name === "browser_act")
          if (openTool === undefined || actTool === undefined)
            throw new Error("Expected browser_open and browser_act in worker tools")

          const localFileAttempt = await openTool
            .execute(
              { tab_ref: "tab-new", url: "file:///etc/passwd" },
              {
                toolCallId: "w-file",
                signal: new AbortController().signal,
                messages: [],
                run: undefined
              }
            )
            .then(
              (value) => value.content,
              (cause) => errorMessage(cause)
            )
          localFileRefusal = localFileAttempt

          const nav = await openTool.execute(
            { tab_ref: "tab-new", url: "https://docs.example.org/guide", read: "text" },
            {
              toolCallId: "w-open",
              signal: new AbortController().signal,
              messages: [],
              run: undefined
            }
          )
          crossOriginOpenResult = nav.content

          crossOriginFillRefusal = String(
            await actTool
              .execute(
                {
                  tab_ref: "tab-new",
                  profile_ref: "default",
                  origin: "https://docs.example.org",
                  action: "fill",
                  target: { node_ref: "@e1" },
                  value: "hello",
                  snapshot_ref: "snap-000000000001"
                },
                {
                  toolCallId: "w-fill",
                  signal: new AbortController().signal,
                  messages: [],
                  run: undefined
                }
              )
              .catch(errorMessage)
          )
          return { status: "done", report: "Read the linked guide." }
        })
    })

    const run = serverRunContext({
      modelUsage: {
        admit: async () => undefined,
        record: async () => undefined
      },
      codeMode: {
        call: async (req) => {
          nestedCalls.push({ name: req.name, args: req.args })
          return { content: "Opened docs guide.", preview: "Opened", data: null }
        },
        changesState: () => true,
        describe: () => undefined,
        scriptFields: () => undefined
      }
    })
    const toolset = createToolset(tools, { toJsonSchema: toolParametersJsonSchema })(run)

    const result = await toolset.execute({
      name: "browser_task",
      args: {
        url: "https://x.com/search?q=memory",
        goal: "Open the linked docs guide and summarize it"
      },
      toolCallId: "task-url"
    })
    expect(seenRole).toBe("background")
    expect(ipcOps).toHaveLength(1)
    expect(ipcOps[0]?.type).toBe("open")
    expect(run.browserObservations.openedHere("tab-new")).toBe(true)
    expect(localFileRefusal).toContain("HTTP or HTTPS")
    expect(crossOriginOpenResult).toBe("Opened docs guide.")
    expect(nestedCalls).toEqual([
      {
        name: "browser_open",
        args: {
          tab_ref: "tab-new",
          url: "https://docs.example.org/guide",
          disposition: "current",
          read: "text"
        }
      }
    ])
    expect(crossOriginFillRefusal).toContain("works only on https://x.com")
    expect(result.content).toContain("Tab: tab-new")
    const entry = toolset.entries().find((item) => item.meta.name === "browser_task")
    expect(entry?.meta.foreground_budget_ms).toBe(60_000)
  })
})
