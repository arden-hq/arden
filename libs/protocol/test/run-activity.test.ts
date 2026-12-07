import { describe, expect, it } from "vitest"
import { SERVER_EVENT_TYPE } from "../src/common/event-types.js"
import { RUN_ACTIVITY_TARGET } from "../src/chat/events/run.js"
import {
  GMAIL_SEND,
  TOOL_DATA,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_KIND,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE
} from "../src/chat/tool-face.js"
import { reduceRunActivity, runActivityView } from "../src/chat/activity.js"
import type { ToolCallResultEvent, ToolCallStartEvent } from "../src/chat/events/tool.js"

const toolStart = (id: string, name: string): ToolCallStartEvent => ({
  type: SERVER_EVENT_TYPE.toolCallStart,
  tool_call_id: id,
  tool_call_name: name,
  parent: { kind: TOOL_PARENT.root },
  display_name: name,
  title: { kind: TOOL_TITLE.untitled },
  kind: TOOL_KIND.filesystem,
  icon: { kind: TOOL_ICON.plain },
  noun: { kind: TOOL_NOUN.unnamed },
  source: { kind: TOOL_SOURCE.unsourced },
  presentation: TOOL_PRESENTATION.work,
  execution: TOOL_EXECUTION.runtime
})

const toolResult = (id: string, name: string): ToolCallResultEvent => ({
  type: SERVER_EVENT_TYPE.toolCallResult,
  tool_call_id: id,
  name,
  content: "ok",
  preview: "ok",
  display_name: name,
  kind: TOOL_KIND.filesystem,
  is_error: false,
  retry: TOOL_RETRY.unstated,
  duration_ms: 10,
  data: { kind: TOOL_DATA.none },
  source_refs: [],
  gmail_send: { kind: GMAIL_SEND.unconfirmed },
  execution: TOOL_EXECUTION.runtime
})

describe("run activity projection", () => {
  it("keeps steady run purpose across tool completion, ignores late captions for completed tools, and clears on empty description", () => {
    const started = reduceRunActivity(undefined, {
      sequence: 1,
      fromOtherRun: false,
      event: {
        type: SERVER_EVENT_TYPE.runStarted,
        session_id: "session-1",
        run_id: "run-1",
        turn_id: "turn-1",
        causes: []
      }
    })
    const withTool = reduceRunActivity(started, {
      sequence: 2,
      fromOtherRun: false,
      event: toolStart("call-1", "file_read")
    })
    const described = reduceRunActivity(withTool, {
      sequence: 3,
      fromOtherRun: false,
      event: {
        type: SERVER_EVENT_TYPE.runActivity,
        run_id: "run-1",
        description: "Inspecting checkout retry logic",
        target: { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids: ["call-1"] }
      }
    })
    const afterTool = reduceRunActivity(described, {
      sequence: 4,
      fromOtherRun: false,
      event: toolResult("call-1", "file_read")
    })

    expect(runActivityView(afterTool)?.purpose).toBe("Inspecting checkout retry logic")

    const staleCallCaption = reduceRunActivity(afterTool, {
      sequence: 5,
      fromOtherRun: false,
      event: {
        type: SERVER_EVENT_TYPE.runActivity,
        run_id: "run-1",
        description: "Stale caption for finished call",
        target: { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids: ["call-1"] }
      }
    })

    expect(runActivityView(staleCallCaption)?.purpose).toBe("Inspecting checkout retry logic")

    const cleared = reduceRunActivity(staleCallCaption, {
      sequence: 6,
      fromOtherRun: false,
      event: {
        type: SERVER_EVENT_TYPE.runActivity,
        run_id: "run-1",
        description: "",
        target: { kind: RUN_ACTIVITY_TARGET.run }
      }
    })

    expect(runActivityView(cleared)?.purpose).toBeNull()
  })
})
