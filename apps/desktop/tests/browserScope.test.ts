import { expect, test } from "bun:test";
import { browserScopeInput } from "@/app/shell/useBrowserShell";

test("browser tabs follow the chat, then the open Space, then the draft's Space or Main", () => {
  expect(browserScopeInput("s1", "chat", null, "main")).toEqual({ kind: "session", sessionId: "s1" });
  expect(browserScopeInput(null, "space", "work", "main")).toEqual({ kind: "space", spaceId: "work" });
  expect(browserScopeInput(null, "chat", null, "health")).toEqual({ kind: "space", spaceId: "health" });
  expect(browserScopeInput(null, "chat", "work", "health")).toEqual({ kind: "space", spaceId: "health" });
  expect(browserScopeInput(null, "home", null, null)).toBeNull();
});
