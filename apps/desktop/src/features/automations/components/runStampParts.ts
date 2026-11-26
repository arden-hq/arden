import { formatClock } from "@arden-hq/std/time";
export const RUN_STAMP_TODAY = "today";

export function runStampParts(iso: string): { day: string; time: string } {
  const date = new Date(iso);
  const today = new Date();
  return {
    day:
      date.toDateString() === today.toDateString()
        ? RUN_STAMP_TODAY
        : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    time: formatClock(date)
  };
}
