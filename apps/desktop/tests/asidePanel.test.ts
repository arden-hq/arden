import { describe, expect, it } from "bun:test";
import {
  ASIDE_PANEL_START,
  asidePanelReducer,
  parseAsideAnswer,
  parseAsideHostEvent
} from "../src/features/aside/lib/asidePanel";

describe("Aside panel reducer", () => {
  it("opens unified surface on tap and attaches async screen capture when ready", () => {
    const s1 = asidePanelReducer(ASIDE_PANEL_START, {
      type: "tap",
      screen: undefined,
      screenAvailable: true
    });
    expect(s1.surface.kind).toBe("main");
    if (s1.surface.kind === "main") expect(s1.surface.includeScreen).toBe(true);

    const sOff = asidePanelReducer(s1, { type: "toggle-screen" });
    const screen = { image: { media_type: "image/jpeg" as const, data: "AAA" }, app_name: "Zoom" };
    const sRespected = asidePanelReducer(sOff, { type: "screen-ready", screen });
    if (sRespected.surface.kind === "main") expect(sRespected.surface.includeScreen).toBe(false);

    const sFailed = asidePanelReducer(s1, { type: "screen-ready", screen: undefined });
    if (sFailed.surface.kind === "main") expect(sFailed.surface.includeScreen).toBe(false);
  });

  it("streams answer deltas into unified surface and keeps lastAnswer on dismiss", () => {
    const sThinking = asidePanelReducer(ASIDE_PANEL_START, { type: "thinking" });
    const sStream1 = asidePanelReducer(sThinking, { type: "answer-delta", delta: "First " });
    const sStream2 = asidePanelReducer(sStream1, { type: "answer-delta", delta: "sentence." });
    expect(sStream2.surface.kind).toBe("main");
    if (sStream2.surface.kind === "main") {
      expect(sStream2.surface.streaming).toBe(true);
      expect(sStream2.surface.answer?.text).toBe("First sentence.");
    }

    const answer = {
      text: "First sentence.",
      sessionId: "aside-1",
      used: ["audio"],
      jobs: ["Checking calendar"],
      handedOff: false
    };
    const sFinal = asidePanelReducer(sStream2, { type: "answer", answer });
    const sClosed = asidePanelReducer(sFinal, { type: "dismiss" });
    expect(sClosed.surface.kind).toBe("none");
    expect(sClosed.lastAnswer).toEqual(answer);

    const sReopened = asidePanelReducer(sClosed, { type: "reopen-last" });
    expect(sReopened.surface.kind).toBe("main");
    if (sReopened.surface.kind === "main") {
      expect(sReopened.surface.answer).toEqual(answer);
      expect(sReopened.surface.streaming).toBe(false);
    }
  });

  it("defaults listening to audio-only and preserves screen toggle across reopen and Stop -> Resume", () => {
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "listen-started", mode: "both" });
    expect(s1.listen).toBe("listening");
    expect(s1.wellOpen).toBe(true);
    expect(s1.activeTab).toBe("transcript");
    expect(s1.muted).toBe(false);
    expect(s1.surface.kind).toBe("main");
    if (s1.surface.kind === "main") expect(s1.surface.includeScreen).toBe(false);

    const screen = { image: { media_type: "image/jpeg" as const, data: "AAA" }, app_name: "VS Code" };
    const sTapped = asidePanelReducer(s1, { type: "tap", screen, listen: "listening" });
    if (sTapped.surface.kind === "main") expect(sTapped.surface.includeScreen).toBe(false);
    const sReady = asidePanelReducer(sTapped, { type: "screen-ready", screen });
    if (sReady.surface.kind === "main") expect(sReady.surface.includeScreen).toBe(false);

    const sWithScreen = asidePanelReducer(s1, { type: "toggle-screen" });
    if (sWithScreen.surface.kind === "main") expect(sWithScreen.surface.includeScreen).toBe(true);
    const sPaused = asidePanelReducer(sWithScreen, {
      type: "listen-stopped",
      lines: 5,
      durationSec: 40
    });
    const sResumed = asidePanelReducer(sPaused, { type: "listen-resumed", mode: "both" });
    if (sResumed.surface.kind === "main") expect(sResumed.surface.includeScreen).toBe(true);

    const sOffAgain = asidePanelReducer(sResumed, { type: "toggle-screen" });
    const sPaused2 = asidePanelReducer(sOffAgain, {
      type: "listen-stopped",
      lines: 6,
      durationSec: 50
    });
    const sResumed2 = asidePanelReducer(sPaused2, { type: "listen-resumed", mode: "both" });
    if (sResumed2.surface.kind === "main") expect(sResumed2.surface.includeScreen).toBe(false);

    const sMuted = asidePanelReducer(s1, { type: "muted", muted: true });
    expect(sMuted.muted).toBe(true);

    const sAsk = asidePanelReducer(sMuted, { type: "tap", screen: undefined });
    expect(sAsk.surface.kind).toBe("main");
    expect(sAsk.wellOpen).toBe(true);

    const sAnswered = asidePanelReducer(sAsk, {
      type: "answer",
      answer: { text: "Reply", sessionId: "a1", used: ["audio"], jobs: [], handedOff: false }
    });
    expect(sAnswered.activeTab).toBe("arden");
    const sCleared = asidePanelReducer(sAnswered, { type: "dismiss" });
    expect(sCleared.surface.kind).toBe("main");
    expect(sCleared.activeTab).toBe("transcript");
    expect(sCleared.turns).toHaveLength(1);
    expect(sCleared.wellOpen).toBe(true);

    const sStopped = asidePanelReducer(sCleared, {
      type: "listen-stopped",
      lines: 14,
      durationSec: 185
    });
    expect(sStopped.listen).toBe("stopped");
    expect(sStopped.muted).toBe(false);
    expect(sStopped.surface).toEqual({ kind: "stopped", lines: 14, durationSec: 185 });

    const sDone = asidePanelReducer(sStopped, { type: "listen-finished" });
    expect(sDone.listen).toBe("off");
    expect(sDone.surface.kind).toBe("none");
    expect(sDone.turns).toEqual([]);
    expect(sDone.transcript).toEqual([]);
    expect(sDone.activeTab).toBe("transcript");
    expect(sDone.wellOpen).toBe(false);
  });

  it("builds a multi-turn thread from prompts, deltas, and final answers", () => {
    const answer = {
      text: "Priya owns it.",
      sessionId: "a1",
      used: [],
      jobs: ["Searching notes"],
      handedOff: false
    };
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "thinking", prompt: " Who owns it? " });
    expect(s1.turns).toEqual([
      { id: "turn-1", prompt: "Who owns it?", text: "", jobs: [], streaming: true }
    ]);
    const s2 = asidePanelReducer(s1, { type: "answer-delta", delta: "Priya " });
    const s3 = asidePanelReducer(s2, { type: "answer-delta", delta: "owns it." });
    expect(s3.turns[0]?.text).toBe("Priya owns it.");
    expect(s3.turns[0]?.streaming).toBe(true);
    const s4 = asidePanelReducer(s3, { type: "answer", answer });
    expect(s4.turns[0]).toEqual({
      id: "turn-1",
      prompt: "Who owns it?",
      text: "Priya owns it.",
      jobs: ["Searching notes"],
      streaming: false
    });
    if (s4.surface.kind === "main") expect(s4.surface.answer).toEqual(answer);

    const s5 = asidePanelReducer(s4, { type: "thinking", prompt: "" });
    expect(s5.turns).toHaveLength(2);
    expect(s5.turns[1]?.prompt).toBeUndefined();
    const s6 = asidePanelReducer(s5, { type: "answer", answer: { ...answer, text: "Recap." } });
    expect(s6.turns.map((turn) => turn.text)).toEqual(["Priya owns it.", "Recap."]);

    const s7 = asidePanelReducer(s6, { type: "clear-answer" });
    expect(s7.turns).toEqual([]);
    if (s7.surface.kind === "main") expect(s7.surface.answer).toBeUndefined();
  });

  it("drops an empty pending turn when the ask fails", () => {
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "thinking", prompt: "Hi" });
    const s2 = asidePanelReducer(s1, { type: "error", id: "e1", message: "Nope" });
    expect(s2.turns).toEqual([]);
  });

  it("uses the held speech as the prompt of a spoken ask", () => {
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "hold-start" });
    const s2 = asidePanelReducer(s1, { type: "hold-transcript", text: "Summarize the timeline" });
    const s3 = asidePanelReducer(s2, { type: "answer-delta", delta: "Thursday." });
    expect(s3.turns[0]?.prompt).toBe("Summarize the timeline");
    expect(s3.turns[0]?.text).toBe("Thursday.");
  });

  it("switches tabs, toggles the well, and flags unread replies while listening", () => {
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "listen-started", mode: "both" });
    const s2 = asidePanelReducer(s1, { type: "toggle-well" });
    expect(s2.wellOpen).toBe(false);
    const s3 = asidePanelReducer(s2, { type: "select-tab", tab: "arden" });
    expect(s3.activeTab).toBe("arden");
    expect(s3.wellOpen).toBe(true);

    const s4 = asidePanelReducer(s3, { type: "thinking", prompt: "Recap" });
    const s5 = asidePanelReducer(s4, { type: "select-tab", tab: "transcript" });
    const s6 = asidePanelReducer(s5, { type: "answer-delta", delta: "Done." });
    expect(s6.activeTab).toBe("transcript");
    expect(s6.ardenUnread).toBe(true);
    const s7 = asidePanelReducer(s6, { type: "select-tab", tab: "arden" });
    expect(s7.ardenUnread).toBe(false);

    const s8 = asidePanelReducer(s7, { type: "dismiss" });
    expect(s8.activeTab).toBe("transcript");
    expect(s8.listen).toBe("listening");
    expect(s8.surface.kind).toBe("main");
  });

  it("starts a fresh thread on a new standalone tap but keeps it while open", () => {
    const answer = { text: "A", sessionId: undefined, used: [], jobs: [], handedOff: false };
    const s1 = asidePanelReducer(ASIDE_PANEL_START, { type: "tap", screen: undefined });
    const s2 = asidePanelReducer(s1, { type: "answer", answer });
    const sRetap = asidePanelReducer(s2, { type: "tap", screen: undefined });
    expect(sRetap.turns).toHaveLength(1);
    const sClosed = asidePanelReducer(s2, { type: "dismiss" });
    const sFresh = asidePanelReducer(sClosed, { type: "tap", screen: undefined });
    expect(sFresh.turns).toEqual([]);
  });

  it("parses host IPC events, muted state, live transcript, and tagged session links safely", () => {
    expect(
      parseAsideHostEvent({ kind: "tap", listenState: "off", screenAvailable: true }, () => "t0")
    ).toEqual({
      type: "tap",
      screen: undefined,
      screenAvailable: true,
      listen: "off"
    });
    expect(parseAsideHostEvent({ kind: "muted", muted: true }, () => "m1")).toEqual({
      type: "muted",
      muted: true
    });
    expect(parseAsideHostEvent({ kind: "sized", manual: true }, () => "s1")).toEqual({
      type: "sized",
      manual: true
    });
    const manualState = asidePanelReducer(ASIDE_PANEL_START, { type: "sized", manual: true });
    expect(manualState.manualSize).toBe(true);
    const ev = parseAsideHostEvent({ kind: "error", message: "Mic dropped" }, () => "e1");
    expect(ev).toEqual({ type: "error", id: "e1", message: "Mic dropped" });
    expect(parseAsideHostEvent({ kind: "unknown" }, () => "e2")).toBeUndefined();
    expect(parseAsideHostEvent({ kind: "thinking", prompt: "Recap" }, () => "x")).toEqual({
      type: "thinking",
      prompt: "Recap"
    });

    const tr = parseAsideHostEvent(
      {
        kind: "transcript",
        lines: [{ seq: 1, at_ms: 1000, channel: "them", text: "Hello there", partial: true }]
      },
      () => "t1"
    );
    expect(tr).toEqual({
      type: "transcript",
      lines: [{ seq: 1, atMs: 1000, channel: "them", text: "Hello there", partial: true }]
    });

    expect(
      parseAsideAnswer({
        answer: "Reply here.",
        session: { kind: "session", session_id: "aside-1" },
        used: ["audio", "screen"],
        jobs: ["Checking calendar"],
        handed_off: false
      })
    ).toEqual({
      text: "Reply here.",
      sessionId: "aside-1",
      used: ["audio", "screen"],
      jobs: ["Checking calendar"],
      handedOff: false
    });
  });
});
