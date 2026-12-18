import type { ToolResult } from "@arden-hq/loop"
import { TOOL_DISPLAY_TITLE_ARGUMENT } from "@arden-hq/protocol/chat"
import { errorMessage } from "@arden-hq/std/errors"
import { describe, expect, it } from "vitest"
import type { ChatRunnerToolRequest } from "../src/chat/runner-contract.js"
import { NESTING } from "../src/persistence/tools/tool-roles.js"
import { runNestedCall, type NestedCall } from "../src/tools/nested-call.js"
import { toolRefusal } from "../src/tools/tool-failure.js"

const admitted: ToolResult = {
  content: "New input is waiting.",
  preview: "Not started",
  is_error: true,
  retryable: true
}

const recordingRun = (log: Array<string>, executed: Array<ChatRunnerToolRequest>) => {
  const execute =
    (kind: string): NestedCall["run"]["executeTool"] =>
    async (request, operation) => {
      log.push(kind)
      executed.push(request)
      return operation({
        approval: { approved: true, feedback: "Go ahead" },
        admit: async () => admitted
      })
    }
  return { executeTool: execute("foreground"), executeDetachedTool: execute("detached") }
}

const baseCall = (
  overrides: Pick<NestedCall, "run" | "send"> & Partial<NestedCall>
): NestedCall => ({
  tool: { name: "file_write", changesState: true, effect: "local_files", source: "_files" },
  toolCallId: "parent:action:file_write",
  parent: { toolCallId: "parent", nesting: { kind: NESTING.task } },
  args: { [TOOL_DISPLAY_TITLE_ARGUMENT]: "Writing the notes", path: "/tmp/notes.md" },
  detached: false,
  signal: new AbortController().signal,
  beforeExecute: undefined,
  ...overrides
})

describe("runNestedCall", () => {
  it("records one nested call with its display title stripped and carries the approval and admission into the toolset call", async () => {
    const log: Array<string> = []
    const executed: Array<ChatRunnerToolRequest> = []
    const validated: Array<Readonly<Record<string, unknown>>> = []
    const settled = await runNestedCall(
      baseCall({
        run: recordingRun(log, executed),
        validate: (args) => {
          log.push("validate")
          validated.push(args)
        },
        send: async (request) => {
          log.push("send")
          const refusal = await request.beforeExecute?.()
          return {
            content: JSON.stringify({
              toolCallId: request.toolCallId,
              name: request.name,
              args: request.args,
              approval: request.approval,
              refusal: refusal?.preview
            }),
            preview: "Wrote notes"
          }
        }
      })
    )
    expect({ log, executed, validated, settled }).toEqual({
      log: ["validate", "foreground", "send"],
      executed: [
        {
          name: "file_write",
          changesState: true,
          effect: "local_files",
          source: "_files",
          toolCallId: "parent:action:file_write",
          args: { path: "/tmp/notes.md" },
          plan: { kind: "call", toolCallId: "parent", nesting: { kind: NESTING.task } }
        }
      ],
      validated: [{ path: "/tmp/notes.md" }],
      settled: {
        args: { path: "/tmp/notes.md" },
        result: {
          content: JSON.stringify({
            toolCallId: "parent:action:file_write",
            name: "file_write",
            args: { path: "/tmp/notes.md" },
            approval: { approved: true, feedback: "Go ahead" },
            refusal: "Not started"
          }),
          preview: "Wrote notes"
        }
      }
    })
  })

  it("asks the caller's own admission first and runs a detached call through the detached executor", async () => {
    const log: Array<string> = []
    const settled = await runNestedCall(
      baseCall({
        run: recordingRun(log, []),
        detached: true,
        beforeExecute: async () => ({ content: "Held", preview: "Caller held it", is_error: true }),
        send: async (request) => ({
          content: (await request.beforeExecute?.())?.preview ?? "none",
          preview: "Ran"
        })
      })
    )
    expect({ log, content: settled.result.content }).toEqual({
      log: ["detached"],
      content: "Caller held it"
    })
  })

  it("refuses before anything is recorded when validation fails", async () => {
    const log: Array<string> = []
    const outcome = await runNestedCall(
      baseCall({
        run: recordingRun(log, []),
        validate: () => {
          throw toolRefusal("The input does not match its schema.", "Invalid input")
        },
        send: async () => ({ content: "ran", preview: "ran" })
      })
    ).then(
      () => "ran",
      (cause: unknown) => errorMessage(cause)
    )
    expect({ log, outcome }).toEqual({ log: [], outcome: "The input does not match its schema." })
  })
})
