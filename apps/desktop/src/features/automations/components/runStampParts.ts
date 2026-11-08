import { formatClock } from "@arden-hq/std/time";
export function runStampParts(iso: string): { day: string; time: string } {
  const date = new Date(iso);
  const today = new Date();
  return {
    day:
      date.toDateString() === today.toDateString()
        ? "today"
        : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    time: formatClock(date)
  };
}
