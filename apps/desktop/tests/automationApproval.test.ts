import { describe, expect, it } from "bun:test";
import { DateTime } from "effect";
import {
  cardFirstRun,
  cardTriggers,
  rowEdited,
  withTriggers
} from "@/domain/approval/automationApproval";
import { scheduleFromTrigger, scheduleLabel } from "@/domain/automation/triggerSchedule";

const clock = { afterMs: Date.UTC(2026, 11, 4, 10, 0, 0), zone: DateTime.zoneMakeOffset(0) };

describe("automationApproval trigger conversion", () => {
  it("parses flat tool time triggers without throwing and computes first run", () => {
    const args = {
      triggers: [
        { type: "time", every: "30m", days: "weekdays", start: "09:00", end: "18:00" },
        { type: "time", at: "09:00", days: "daily" },
        { type: "time", at: "14:30", on: "2026-12-05" },
        { type: "time", at: "16:00" }
      ]
    };

    const specs = cardTriggers(args);
    expect(specs).toEqual([
      {
        type: "time",
        schedule: {
          kind: "interval",
          every: "30m",
          days: { kind: "days", days: "weekdays" },
          window: { kind: "between", start: "09:00", end: "18:00" }
        }
      },
      {
        type: "time",
        schedule: { kind: "daily", at: "09:00", days: "daily" }
      },
      {
        type: "time",
        schedule: { kind: "once", at: "14:30", on: "2026-12-05" }
      },
      {
        type: "time",
        schedule: { kind: "next", at: "16:00" }
      }
    ]);
    expect(cardFirstRun(args, clock)).toBe(Date.UTC(2026, 11, 4, 10, 30, 0));
    expect(specs?.map((t) => scheduleLabel(scheduleFromTrigger(t))).length).toBe(4);
  });

  it("parses flat event, idle, and count triggers and round-trips through withTriggers", () => {
    const requested = {
      triggers: [
        { type: "event", event_type: "email.received", run_only_if: "from Alice" },
        { type: "event", event_type: "event_approaching", lead_minutes: 15 },
        {
          type: "event",
          event_type: "mcp.event",
          mcp_event: { server: "linear", event: "issue.created", arguments: { team: "eng" } }
        },
        { type: "idle", idle_minutes: 20 },
        { type: "count", every_n: 5 }
      ]
    };

    const specs = cardTriggers(requested);
    expect(specs).toHaveLength(5);
    if (specs === undefined) throw new Error("expected parsed specs");
    const roundTripped = withTriggers(requested, specs);
    expect(roundTripped).toEqual(requested);
    expect(rowEdited("when", requested, roundTripped)).toBe(false);

    const edited = withTriggers(requested, [
      { type: "time", schedule: { kind: "daily", at: "08:30", days: "weekdays" } }
    ]);
    expect(edited["triggers"]).toEqual([{ type: "time", at: "08:30", days: "weekdays" }]);
    expect(rowEdited("when", requested, edited)).toBe(true);
  });

  it("returns undefined for malformed triggers instead of crashing", () => {
    expect(cardTriggers({ triggers: [{ type: "time" }] })).toBeUndefined();
    expect(cardTriggers({ triggers: [{ type: "time", at: "99:99" }] })).toBeUndefined();
    expect(cardTriggers({ triggers: [{ type: "event", event_type: "unknown" }] })).toBeUndefined();
    expect(cardFirstRun({ triggers: [{ type: "time" }] }, clock)).toBeUndefined();
  });
});
