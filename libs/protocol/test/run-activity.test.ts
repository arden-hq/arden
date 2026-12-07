import { describe, expect, it } from "vitest"
import { SERVER_EVENT_TYPE } from "../src/common/event-types.js"
import { RUN_ACTIVITY_TARGET } from "../src/chat/events/run.js"
import { TOOL_PARENT } from "../src/chat/tool-face.js"
import { reduceRunActivity, runActivityView } from "../src/chat/activity.js"

describe("run activity projection", () => {
  it("keeps steady run purpose across tool completion and clears it on empty description", () => {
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
      event: {
        type: SERVER_EVENT_TYPE.toolCallStart,
        tool_call_id: "call-1",
        tool_call_name: "file_read",
        parent: { kind: TOOL_PARENT.root }
      }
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
      event: {
        type: SERVER_EVENT_TYPE.toolCallResult,
        tool_call_id: "call-1",
        message_id: "msg-1",
        content: "ok"
      }
    })

    expect(runActivityView(afterTool)?.purpose).toBe("Inspecting checkout retry logic")

    const cleared = reduceRunActivity(afterTool, {
      sequence: 5,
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
