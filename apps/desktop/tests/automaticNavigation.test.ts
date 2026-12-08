import { expect, test } from "bun:test";
import { navigationYields } from "@/actions/navigationMode";
import { replacesHistoryEntry } from "@/lib/navigation/appHistory";
import { getState, setState } from "@/stores";

const MAIN_CHAT_SESSION_ID = "main-chat";


test("automatic navigation yields to an open panel, Settings included; the person's does not", () => {
  const intent = new AbortController().signal;
  setState({ workspace: null });
  expect(navigationYields(intent, "automatic")).toBe(false);
  getState().openPanel({ panel: "settings", tab: null, target: null });
  expect(navigationYields(intent, "automatic")).toBe(true);
  expect(navigationYields(intent, "person")).toBe(false);
  setState({ workspace: null });
});

test("automatic navigation yields to any newer intent", () => {
  const newer = new AbortController();
  newer.abort();
  expect(navigationYields(newer.signal, "automatic")).toBe(true);
});

test("a Space that loads into its own chat is one visit in Back history", () => {
  const spaceOf = (sessionId: string) => (sessionId === MAIN_CHAT_SESSION_ID ? "main" : "work");
  const loading = { kind: "space", space_id: "main" } as const;
  expect(replacesHistoryEntry(loading, { kind: "session", session_id: "main-chat", turn: { kind: "latest" } }, spaceOf)).toBe(true);
  expect(replacesHistoryEntry(loading, { kind: "session", session_id: "other", turn: { kind: "latest" } }, spaceOf)).toBe(false);
});
