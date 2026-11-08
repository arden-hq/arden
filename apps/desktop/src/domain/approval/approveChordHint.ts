const HINT_USES = 3;
const HINT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface ApproveChordHint {
  readonly firstShownAt: string | null;
  readonly used: number;
}

export const INITIAL_APPROVE_CHORD_HINT: ApproveChordHint = { firstShownAt: null, used: 0 };

export function isApproveChordHint(value: unknown): value is ApproveChordHint {
  if (typeof value !== "object" || value === null) return false;
  const { firstShownAt, used } = value as Record<string, unknown>;
  return (
    (firstShownAt === null || typeof firstShownAt === "string") &&
    typeof used === "number" &&
    Number.isInteger(used) &&
    used >= 0
  );
}

export function approveChordHintShown(hint: ApproveChordHint, now: number): boolean {
  if (hint.used >= HINT_USES) return false;
  if (hint.firstShownAt === null) return true;
  const since = now - Date.parse(hint.firstShownAt);
  return !(since >= HINT_DAYS * DAY_MS);
}
