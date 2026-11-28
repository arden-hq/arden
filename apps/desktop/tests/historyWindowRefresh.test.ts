import { expect, test } from "bun:test";
import { PAGE_BOUNDS, type HistoryPage } from "@arden-hq/protocol/chat";
import { getState, setState } from "@/stores";
import { assistantRow } from "@/stores/ui-message";

const page = (before: string, more: boolean): HistoryPage => ({
  has_more_before: more,
  has_more_after: false,
  bounds: { kind: PAGE_BOUNDS.bounded, before, after: "c-end" }
});
const rows = (...ids: string[]) => ids.map((id) => assistantRow({ id, content: id }));

test("a fresh head window keeps the older pages the person loaded in this visit", () => {
  const saved = getState();
  try {
    getState().setCurrentSession("chat-a");
    getState().setHistory(rows("m3", "m4"), page("c-m3", true));
    getState().prependHistory(rows("m1", "m2"), page("c-m1", false));
    expect(getState().order).toEqual(["m1", "m2", "m3", "m4"]);

    getState().setHistory(rows("m3", "m4", "m5"), page("c-m3", true));
    expect(getState().order).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(getState().sessionView.historyHasMoreBefore).toBe(false);
    expect(getState().sessionView.historyBeforeCursor).toBe("c-m1");

    getState().setCurrentSession("chat-b");
    getState().setCurrentSession("chat-a");
    getState().setHistory(rows("m3", "m4", "m5"), page("c-m3", true));
    expect(getState().order).toEqual(["m3", "m4", "m5"]);
    expect(getState().sessionView.historyHasMoreBefore).toBe(true);
  } finally {
    setState(saved, true);
  }
});

test("a refresh over fully loaded older pages counts the history as complete", () => {
  const saved = getState();
  try {
    getState().setCurrentSession("chat-c");
    getState().setHistory(rows("m3", "m4"), page("c-m3", true));
    getState().prependHistory(rows("m1", "m2"), page("c-m1", false));
    setState({ localTranscript: { ...getState().localTranscript, hiddenAfter: "gone" } });
    getState().setHistory(rows("m3", "m4", "m5"), page("c-m3", true));
    expect(getState().sessionView.historyHasMoreBefore).toBe(false);
    expect(getState().localTranscript.hiddenAfter).toBeNull();
  } finally {
    setState(saved, true);
  }
});
