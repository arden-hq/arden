import { expect, test } from "bun:test";
import { skippedEventTaskId } from "@/features/automations/lib/automationRuns";

test("a skipped Task event opens its Task whether or not the link carries a ref", () => {
  expect(skippedEventTaskId({ kind: "task", item_id: "work:a" })).toBe("work:a");
  expect(skippedEventTaskId({ kind: "task_with_ref", item_id: "work:b", task_ref: "b~123456" })).toBe("work:b");
  expect(skippedEventTaskId({ kind: "chat", session_id: "s", session_ref: "r" })).toBeUndefined();
  expect(skippedEventTaskId({ kind: "none" })).toBeUndefined();
});
