import type { SessionListItem } from "@/api/types";

const READ_MARK_FIELDS: ReadonlySet<string> = new Set(["has_unread", "last_accessed_at"]);

export function isReadMarkOnly(previous: SessionListItem, next: SessionListItem): boolean {
  if (next.has_unread) return false;
  let marked = false;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const before: unknown = Reflect.get(previous, key) ?? null;
    const after: unknown = Reflect.get(next, key) ?? null;
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (!READ_MARK_FIELDS.has(key)) return false;
    marked = true;
  }
  return marked;
}
