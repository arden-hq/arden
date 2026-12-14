import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { decodeClosedLowLimitNotes, isLowLimitNoteClosed } from "@/lib/planLimits";
import {
  closeLowLimitNote,
  loadClosedLowLimitNotes,
  usePlanLimitsStore
} from "@/stores/plan-limits";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const CLOSED_LOW_NOTES_KEY = "arden.desktop.closedLimitNotes";
const WEEKLY_SECONDS = 604_800;
const FIVE_HOUR_SECONDS = 18_000;

test("low-limit dismissal hides a window until its reset deadline regardless of timestamp jitter", () => {
  const closed = { [WEEKLY_SECONDS]: "2026-12-19T05:00:00.000Z" };
  const beforeReset = Date.parse("2026-12-18T12:00:00.000Z");
  const afterReset = Date.parse("2026-12-19T05:00:00.000Z");

  expect(isLowLimitNoteClosed(closed, { window_seconds: WEEKLY_SECONDS }, beforeReset)).toBe(true);
  expect(isLowLimitNoteClosed(closed, { window_seconds: FIVE_HOUR_SECONDS }, beforeReset)).toBe(
    false
  );
  expect(isLowLimitNoteClosed(closed, { window_seconds: WEEKLY_SECONDS }, afterReset)).toBe(false);
});

test("decodeClosedLowLimitNotes keeps valid future entries and drops invalid or expired ones", () => {
  const now = Date.parse("2026-12-14T15:00:00.000Z");
  expect(
    decodeClosedLowLimitNotes(
      {
        [WEEKLY_SECONDS]: "2026-12-19T05:00:00.000Z",
        [FIVE_HOUR_SECONDS]: "2026-12-14T14:00:00.000Z",
        bad: "2026-12-19T05:00:00.000Z",
        "-5": "2026-12-19T05:00:00.000Z",
        "3600": "not-a-date"
      },
      now
    )
  ).toEqual({
    [WEEKLY_SECONDS]: "2026-12-19T05:00:00.000Z"
  });
});

test("closing a 5-hour note preserves a closed weekly note and prunes expired entries on save", () => {
  const previousClosedLowNotes = usePlanLimitsStore.getState().closedLowNotes;
  try {
    localStorage.clear();
    usePlanLimitsStore.setState({ closedLowNotes: {} });

    const monday = Date.parse("2026-12-14T15:00:00.000Z");
    const weeklyReset = "2026-12-19T05:00:00.000Z";
    const fiveHourReset = "2026-12-14T19:00:00.000Z";

    closeLowLimitNote({ window_seconds: WEEKLY_SECONDS, resets_at: weeklyReset }, monday);
    closeLowLimitNote({ window_seconds: FIVE_HOUR_SECONDS, resets_at: fiveHourReset }, monday);

    expect(loadClosedLowLimitNotes(monday)).toEqual({
      [WEEKLY_SECONDS]: weeklyReset,
      [FIVE_HOUR_SECONDS]: fiveHourReset
    });

    const tuesday = Date.parse("2026-12-15T10:00:00.000Z");
    const dailySeconds = 86_400;
    const dailyReset = "2026-12-16T10:00:00.000Z";
    closeLowLimitNote({ window_seconds: dailySeconds, resets_at: dailyReset }, tuesday);
    expect(loadClosedLowLimitNotes(tuesday)).toEqual({
      [WEEKLY_SECONDS]: weeklyReset,
      [dailySeconds]: dailyReset
    });

    localStorage.setItem(CLOSED_LOW_NOTES_KEY, JSON.stringify("corrupt"));
    expect(loadClosedLowLimitNotes(tuesday)).toEqual({});
  } finally {
    usePlanLimitsStore.setState({ closedLowNotes: previousClosedLowNotes });
    localStorage.clear();
  }
});
