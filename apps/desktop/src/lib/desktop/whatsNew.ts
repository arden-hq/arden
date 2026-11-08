export interface ReleaseNotes {
  readonly version: string;
  readonly date: string;
  readonly draft: boolean;
  readonly new: readonly string[];
  readonly fixed: readonly string[];
}

export interface UpdateNotes {
  readonly new: readonly string[];
  readonly fixed: readonly string[];
  readonly date: string | undefined;
}

export function releaseDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) return date;
  return new Date(year, month - 1, day).toLocaleDateString([], { month: "short", day: "numeric" });
}
