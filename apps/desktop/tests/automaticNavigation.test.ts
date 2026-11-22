import { expect, test } from "bun:test";
import { navigationYields } from "@/actions/navigationMode";
import { arrivalOf } from "@/actions/navigation";
import { replacesHistoryEntry } from "@/lib/navigation/appHistory";
import { getState, setState } from "@/stores";

test("automatic navigation yields to an open panel, Settings included; the person's does not", () => {
  const intent = new AbortController().signal;
  setState({ workspace: null });
  expect(navigationYields(intent, "automatic")).toBe(false);
  getState().openPanel({ panel: "settings", tab: null });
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
  const spaceOf = (sessionId: string) => (sessionId === "main-chat" ? "main" : "work");
  const loading = { kind: "space", space_id: "main" } as const;
  expect(replacesHistoryEntry(loading, { kind: "session", session_id: "main-chat" }, spaceOf)).toBe(true);
  expect(replacesHistoryEntry(loading, { kind: "session", session_id: "other" }, spaceOf)).toBe(false);
});

test("a destination reports whether the Space really opened", () => {
  expect(arrivalOf("opened")).toEqual({ ok: true });
  expect(arrivalOf("yielded")).toEqual({ ok: true });
  expect(arrivalOf("failed").ok).toBe(false);
});
