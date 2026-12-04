import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AgentTerminalEntry } from "@/features/chat/lib/agentTerminal";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function entry(key: string, output: string | undefined): AgentTerminalEntry {
  return {
    key,
    turnId: undefined,
    runId: undefined,
    toolCallId: key,
    activityItemId: key,
    arguments: undefined,
    command: "ls",
    cwd: undefined,
    access: undefined,
    status: "succeeded",
    output,
    outputTruncated: false,
    compact: false,
    durationMs: undefined,
    exitCode: 0,
    leftRunning: false
  };
}

test("command history folds long output to its first lines and expands to all of it", async () => {
  const { AgentTerminalPanel } = await import("@/features/chat/terminal/AgentTerminalPanel");
  const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(AgentTerminalPanel, {
        visible: true,
        entries: [
          entry("long", `${lines.join("\n")}\n`),
          entry("short", "one\ntwo\n"),
          entry("empty", ""),
          entry("none", undefined)
        ]
      })
    )
  );
  const outputs = () => [...host.querySelectorAll("pre")];
  expect(outputs().map((pre) => pre.textContent)).toEqual([
    lines.slice(0, 8).join("\n"),
    "one\ntwo",
    ""
  ]);
  expect(outputs()[0]?.dataset.folded).toBe("true");
  expect(outputs()[1]?.dataset.folded).toBe("false");
  const more = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Show")
  );
  expect(more?.textContent).toBe("Show 4 more lines");
  await act(async () => more?.click());
  expect(outputs()[0]?.textContent).toBe(lines.join("\n"));
  expect(outputs()[0]?.dataset.folded).toBe("false");
  expect(more?.textContent).toBe("Show less");
  await act(async () => root.unmount());
  host.remove();
});
