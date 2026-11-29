export function statusWord<S extends string>(
  state: S,
  words: Partial<Record<S, string>>
): string | null {
  return words[state] ?? null;
}
