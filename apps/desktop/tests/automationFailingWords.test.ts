import { expect, test } from "bun:test";
import { failingWords } from "../src/features/automations/lib/home";

const ran = (recent: Parameters<typeof failingWords>[0]["recent_statuses"]) => ({
  activity: { kind: "idle" as const },
  last_run: { kind: "ran" as const, at: new Date(Date.now() - 5 * 3_600_000).toISOString() },
  recent_statuses: recent
});

test("a failed run names the status and the time, never a link label like the error", () => {
  const words = failingWords(ran(["failed"]));
  expect(words.status).toBe("Failed");
  expect(words.when).toBe("5h ago");
});

test("a blocked run says Blocked", () => {
  expect(failingWords(ran(["blocked"])).status).toBe("Blocked");
});
