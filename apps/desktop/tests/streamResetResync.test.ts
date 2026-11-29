import { afterAll, expect, mock, test } from "bun:test";

const roster = { ...(await import("@/actions/session-roster")) };
const outage = new Error("daemon restarting");
void mock.module("@/actions/session-roster", () => ({
  ...roster,
  refreshSessions: () => Promise.reject(outage)
}));
afterAll(() => {
  void mock.module("@/actions/session-roster", () => roster);
});
const { handleAutomationEvent, StreamResyncError } = await import(
  "@/features/automations/hooks/automationEventProjection"
);

test("any read failing during a stream reset is a retryable resync failure", async () => {
  const failure = await Promise.resolve(
    handleAutomationEvent({
      type: "stream_reset",
      session_id: "session-1",
      seq: 1,
      reason: "replay_gap"
    })
  ).then(
    () => undefined,
    (error: unknown) => error
  );
  expect(failure).toBeInstanceOf(StreamResyncError);
  expect(failure).toHaveProperty("cause", outage);
});
