import { describe, expect, test } from "bun:test";
import { messageEnd } from "@arden-hq/protocol/chat";
import {
  isImmediateLiveStep,
  liveStepKind,
  primaryRunActivity,
  quietStartDelayMs,
  stripPresence
} from "../src/domain/run/liveStatus";
import { liveTurnPhase } from "../src/features/chat/lib/turnPhases";
import { selectForegroundThinking } from "../src/features/chat/lib/foregroundRunStatus";
import { nextReadingRunId } from "../src/lib/readingMessage";
import { activityItemOf } from "../src/stores/activity-item";
import { applyLiveTranscriptEvents, liveTranscriptFromHistory } from "../src/stores/live-transcript";
import { UI_ROLE, type UiMessage } from "../src/stores/message-types";
import { buildTranscriptDisplay } from "../src/stores/transcript-display";
import { activityRow, assistantRow, reasoningRow, turnMeta, userRow } from "../src/stores/ui-message";
import { getState } from "../src/stores";
import { framed, idleHistory, runStarted, toolStarted } from "./chatEventFixtures";

const thinkingState = (
  currentTurnId: string | null,
  order: string[],
  messages: ReturnType<typeof liveTranscriptFromHistory>["messages"]
) => ({
  ...getState(),
  running: true,
  currentTurnId,
  order,
  messages
});

describe("primaryRunActivity", () => {
  test("keeps steady purpose across brief thinking phases while showing Thinking before purpose arrives", () => {
    const beforePurpose = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: true,
      answer: "none",
      purpose: null,
      remainingWork: false,
      runId: null
    });
    expect(beforePurpose.readout.text).toBe("Thinking");

    const duringThinking = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: true,
      answer: "none",
      purpose: "Inspecting checkout retry logic",
      remainingWork: false,
      runId: null
    });
    expect(duringThinking.readout.text).toBe("Inspecting checkout retry logic");

    const whileReading = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: true,
      call: null,
      thinking: false,
      answer: "none",
      purpose: "Inspecting checkout retry logic",
      remainingWork: false,
      runId: null
    });
    expect(whileReading.readout.text).toBe("Reading your message");
    expect(whileReading.immediate).toBe(true);
  });

  test("varies the reading phrase deterministically per runId", () => {
    const readingFor = (runId: string) =>
      primaryRunActivity({
        control: { kind: "none" },
        work: "model",
        reading: true,
        call: null,
        thinking: false,
        answer: "none",
        purpose: null,
        remainingWork: false,
        runId
      });

    const first = readingFor("run-alpha");
    expect(readingFor("run-alpha")).toEqual(first);
    expect(first.readout.step).toBe("reading");
    expect(first.immediate).toBe(true);

    const seen = new Set(
      Array.from({ length: 64 }, (_, index) => readingFor(`run-${index}`).readout.text)
    );
    expect(seen).toEqual(
      new Set([
        "Reading your message",
        "Taking a look",
        "Having a look",
        "Catching up",
        "On it",
        "Reading it over"
      ])
    );
  });

  test("yields stale purpose and working text into quiet composing when answering, and hides once settled", () => {
    const composing = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: false,
      answer: "streaming",
      purpose: "Searching H-1B filings",
      remainingWork: false,
      runId: null
    });
    expect(composing.readout.step).toBe("composing");
    expect(composing.readout.text).toBe("");
    expect(composing.immediate).toBe(true);
    expect(composing.visible).toBe(true);

    const settling = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: false,
      answer: "settled",
      purpose: "Searching H-1B filings",
      remainingWork: false,
      runId: null
    });
    expect(settling.readout.step).toBe("settling");
    expect(settling.visible).toBe(false);

    const approvalDuringAnswer = primaryRunActivity({
      control: { kind: "approval" },
      work: "model",
      reading: false,
      call: null,
      thinking: false,
      answer: "streaming",
      purpose: null,
      remainingWork: false,
      runId: null
    });
    expect(approvalDuringAnswer.readout.step).toBe("control:approval");
    expect(approvalDuringAnswer.visible).toBe(true);
    expect(isImmediateLiveStep(approvalDuringAnswer.readout.step)).toBe(true);
    expect(liveStepKind(approvalDuringAnswer.readout.step)).toBe("control");
  });

  test("applies quiet start only to generic working and thinking fallback steps", () => {
    expect(quietStartDelayMs("working")).toBe(5_000);
    expect(quietStartDelayMs("thinking")).toBe(2_500);
    expect(quietStartDelayMs("reading")).toBeNull();
    expect(quietStartDelayMs("reconnecting")).toBeNull();
    expect(quietStartDelayMs("composing")).toBeNull();
    expect(quietStartDelayMs("purpose:Checking build logs")).toBeNull();
    expect(quietStartDelayMs("control:approval")).toBeNull();
  });
});

describe("quiet beat", () => {
  test("hides the strip while each bubble lands, then allows quiet dots, and yields to tools and controls", () => {
    expect(stripPresence({ step: "composing", landed: "m-1:1", quietAfter: null })).toBe("beat");
    expect(stripPresence({ step: "composing", landed: "m-1:1", quietAfter: "m-1:1" })).toBe("dots");
    expect(stripPresence({ step: "composing", landed: "m-1:2", quietAfter: "m-1:1" })).toBe("beat");
    expect(stripPresence({ step: "composing", landed: "m-2:1", quietAfter: "m-1:1" })).toBe("beat");
    expect(stripPresence({ step: "working", landed: "m-1:2", quietAfter: "m-1:1" })).toBe("shown");
    expect(stripPresence({ step: "control:approval", landed: "m-1:2", quietAfter: null })).toBe(
      "shown"
    );
  });
});

describe("turn and thinking strip state machine", () => {
  test("commentary followed by tool work is not answering until trailing assistant prose arrives", () => {
    const u1 = userRow({ id: "t-1", turnId: "t-1", content: "Check filings" });
    const c1 = assistantRow({ id: "m-1", turnId: "t-1", content: "Let me look that up." });
    const a1 = activityRow({
      id: "act-1",
      turnId: "t-1",
      content: "",
      activity: {
        label: "Calling",
        done: false,
        items: [
          activityItemOf({
            id: "call-1",
            toolCallId: "call-1",
            kind: "web_search",
            target: "web_search",
            semanticKind: null
          })
        ]
      }
    });
    const m2 = assistantRow({ id: "m-2", turnId: "t-1", content: "Found five filings." });

    const duringTool = buildTranscriptDisplay(
      new Map<string, UiMessage>([
        [u1.id, u1],
        [c1.id, c1],
        [a1.id, a1]
      ])
    );
    const toolPhase = liveTurnPhase({
      running: true,
      currentTurnId: "t-1",
      segments: [{ turnId: "t-1", userId: "t-1", childIds: ["m-1", "act-1"] }],
      transcriptDisplay: duringTool
    });
    expect(toolPhase?.answering).toBe(false);
    expect(toolPhase?.answerId).toBeNull();

    const duringAnswer = buildTranscriptDisplay(
      new Map<string, UiMessage>([
        [u1.id, u1],
        [c1.id, c1],
        [a1.id, a1],
        [m2.id, m2]
      ])
    );
    const answerPhase = liveTurnPhase({
      running: true,
      currentTurnId: "t-1",
      segments: [{ turnId: "t-1", userId: "t-1", childIds: ["m-1", "act-1", "m-2"] }],
      transcriptDisplay: duringAnswer
    });
    expect(answerPhase?.answering).toBe(true);
    expect(answerPhase?.answerId).toBe("m-2");
  });

  test("REASONING_MESSAGE_END closes thinking state and prose arrival preserves ongoing tool status", () => {
    const sessionId = "s-1";
    const initial = liveTranscriptFromHistory(idleHistory({ sessionId }));
    const afterStart = applyLiveTranscriptEvents(initial, [
      framed(runStarted(sessionId, "r-1", "t-1"), { sessionId, sequence: 1 }),
      framed(toolStarted("call-1", "web_search"), { sessionId, sequence: 2 }),
      framed(
        {
          type: "REASONING_MESSAGE_START",
          message_id: "rs-1",
          record: { kind: "unowned" },
          role: "reasoning"
        },
        { sessionId, sequence: 3 }
      ),
      framed(
        { type: "REASONING_MESSAGE_CONTENT", message_id: "rs-1", delta: "Thinking..." },
        { sessionId, sequence: 4 }
      )
    ]).state;

    const actRow = afterStart.messages.get("activity:call-1");
    expect(actRow?.role === UI_ROLE.activity && actRow.activity.items[0]?.status).toBe("ongoing");
    expect(selectForegroundThinking(thinkingState("t-1", afterStart.order, afterStart.messages))).toBe(
      true
    );

    const afterEnd = applyLiveTranscriptEvents(afterStart, [
      framed(
        {
          type: "REASONING_MESSAGE_END",
          message_id: "rs-1",
          ...messageEnd("Thinking...")
        },
        { sessionId, sequence: 5 }
      )
    ]).state;

    expect(selectForegroundThinking(thinkingState("t-1", afterEnd.order, afterEnd.messages))).toBe(
      false
    );

    const closedReasoning = reasoningRow({
      id: "rs-2",
      turnId: "t-1",
      content: "done",
      turn: turnMeta({ startedAt: 10, endedAt: 20, durationMs: 10 })
    });
    expect(
      selectForegroundThinking(thinkingState("t-1", ["rs-2"], new Map([["rs-2", closedReasoning]])))
    ).toBe(false);
  });

  test("nextReadingRunId converges on replay and ignores empty TEXT_MESSAGE_START", () => {
    const sessionId = "s-1";
    const taken = nextReadingRunId({
      current: undefined,
      currentRunId: "r-1",
      event: {
        ...framed({ type: "input_taken", run_id: "r-1" }, { sessionId, sequence: 1 }),
        replay: true
      }
    });
    expect(taken).toBe("r-1");

    const afterStart = nextReadingRunId({
      current: taken,
      currentRunId: "r-1",
      event: {
        ...framed(
          { type: "TEXT_MESSAGE_START", message_id: "m-1", record: { kind: "unowned" } },
          { sessionId, sequence: 2 }
        ),
        replay: true
      }
    });
    expect(afterStart).toBe("r-1");

    const afterContent = nextReadingRunId({
      current: afterStart,
      currentRunId: "r-1",
      event: {
        ...framed(
          { type: "TEXT_MESSAGE_CONTENT", message_id: "m-1", delta: "Hello" },
          { sessionId, sequence: 3 }
        ),
        replay: true
      }
    });
    expect(afterContent).toBeUndefined();
  });

  test("detached ongoing tool settles on run_cancelled and earlier final_answer does not mask continued prose", () => {
    const sessionId = "s-1";
    const initial = liveTranscriptFromHistory(idleHistory({ sessionId }));
    const afterProse = applyLiveTranscriptEvents(initial, [
      framed(runStarted(sessionId, "r-1", "t-1"), { sessionId, sequence: 1 }),
      framed(toolStarted("call-1", "web_search"), { sessionId, sequence: 2 }),
      framed(
        {
          type: "TEXT_MESSAGE_START",
          message_id: "part-2",
          record: { kind: "part", record_id: "seed-1" },
          role: "assistant"
        },
        { sessionId, sequence: 3 }
      ),
      framed(
        { type: "TEXT_MESSAGE_CONTENT", message_id: "part-2", delta: "Working on it." },
        { sessionId, sequence: 4 }
      )
    ]).state;
    const detached = afterProse.messages.get("activity:call-1");
    expect(detached?.role === UI_ROLE.activity && detached.activity.items[0]?.status).toBe(
      "ongoing"
    );

    const afterCancel = applyLiveTranscriptEvents(afterProse, [
      framed({ type: "run_cancelled", run_id: "r-1", turn_id: "t-1" }, { sessionId, sequence: 5 })
    ]).state;
    const settled = afterCancel.messages.get("activity:call-1");
    expect(settled?.role === UI_ROLE.activity && settled.activity.items[0]?.status).toBe(
      "executed"
    );
    expect(settled?.role === UI_ROLE.activity && settled.activity.items[0]?.error).toBe(true);

    const u1 = userRow({ id: "t-2", turnId: "t-2", content: "First" });
    const oldFinal = assistantRow({
      id: "m-old",
      turnId: "t-2",
      content: "First answer",
      assistantPhase: "final_answer"
    });
    const steer = userRow({ id: "u-steer", turnId: "t-2", content: "Follow up", startsTurn: false });
    const newReply = assistantRow({ id: "m-new", turnId: "t-2", content: "Second answer" });
    const display = buildTranscriptDisplay(
      new Map<string, UiMessage>([
        [u1.id, u1],
        [oldFinal.id, oldFinal],
        [steer.id, steer],
        [newReply.id, newReply]
      ])
    );
    const phase = liveTurnPhase({
      running: true,
      currentTurnId: "t-2",
      segments: [{ turnId: "t-2", userId: "t-2", childIds: ["m-old", "u-steer", "m-new"] }],
      transcriptDisplay: display
    });
    expect(phase?.answering).toBe(true);
    expect(phase?.answerId).toBe("m-new");
  });
});
