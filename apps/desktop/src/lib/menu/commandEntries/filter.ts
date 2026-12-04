import { UI_ROLE } from "@/stores/message-types";
import { SECTION_ORDER, type CommandEntry } from "@/lib/menu/commandEntries/types";

const HIDDEN_BY_DEFAULT: ReadonlySet<CommandEntry["section"]> = new Set([
  "session",
  "space",
  "automation"
]);
const DEFAULT_SECTION_LIMIT: Record<CommandEntry["section"], number | undefined> = {
  suggested: 30,
  open: undefined,
  space: undefined,
  automation: undefined,
  appearance: undefined,
  provider: undefined,
  model: undefined,
  session: 6,
  system: undefined
};
const SEARCH_TOTAL_LIMIT = 30;
const SEARCH_SECTION_LIMIT: Record<CommandEntry["section"], number> = {
  suggested: SEARCH_TOTAL_LIMIT,
  open: SEARCH_TOTAL_LIMIT,
  space: 12,
  automation: 12,
  appearance: SEARCH_TOTAL_LIMIT,
  provider: SEARCH_TOTAL_LIMIT,
  model: SEARCH_TOTAL_LIMIT,
  session: 12,
  system: SEARCH_TOTAL_LIMIT
};

export function lastAssistantId(
  order: string[],
  messages: Map<string, { role: string }>
): string | null {
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    if (id !== undefined && messages.get(id)?.role === UI_ROLE.assistant) return id;
  }
  return null;
}

function matchRank(entry: CommandEntry, q: string): number {
  const label = entry.label.trim().toLowerCase();
  if (label === q) return 0;
  if (label.startsWith(q)) return 1;
  if (label.includes(q)) return 2;
  return 3;
}

export function filterEntries(entries: CommandEntry[], query: string): CommandEntry[] {
  const q = query.trim().toLowerCase();
  const buckets = new Map<CommandEntry["section"], CommandEntry[]>();
  if (!q) {
    for (const entry of entries) {
      if (HIDDEN_BY_DEFAULT.has(entry.section) && entry.section !== "session") continue;
      const bucket = buckets.get(entry.section) ?? [];
      const limit = DEFAULT_SECTION_LIMIT[entry.section];
      if (limit !== undefined && bucket.length >= limit) continue;
      bucket.push(entry);
      buckets.set(entry.section, bucket);
    }
    const out: CommandEntry[] = [];
    for (const section of SECTION_ORDER) {
      const items = buckets.get(section);
      if (items !== undefined) out.push(...items);
    }
    return out;
  }
  const tokens = q.split(/\s+/);
  const rankedBuckets = new Map<CommandEntry["section"], { entry: CommandEntry; rank: number }[]>();
  for (const entry of entries) {
    if (!tokens.every((token) => entry.search.includes(token))) continue;
    const bucket = rankedBuckets.get(entry.section) ?? [];
    bucket.push({ entry, rank: matchRank(entry, q) });
    rankedBuckets.set(entry.section, bucket);
  }
  const out: CommandEntry[] = [];
  for (const section of SECTION_ORDER) {
    const items = rankedBuckets.get(section);
    if (items === undefined) continue;
    const remaining = SEARCH_TOTAL_LIMIT - out.length;
    if (remaining <= 0) break;
    items.sort((a, b) => a.rank - b.rank);
    const take = Math.min(items.length, SEARCH_SECTION_LIMIT[section], remaining);
    for (let i = 0; i < take; i += 1) {
      const hit = items[i];
      if (hit !== undefined) out.push(hit.entry);
    }
  }
  return out;
}

export function groupBySection(entries: CommandEntry[]): {
  section: CommandEntry["section"];
  items: CommandEntry[];
}[] {
  const buckets = new Map<CommandEntry["section"], CommandEntry[]>();
  for (const e of entries) {
    const arr = buckets.get(e.section) ?? [];
    arr.push(e);
    buckets.set(e.section, arr);
  }
  const out: { section: CommandEntry["section"]; items: CommandEntry[] }[] = [];
  for (const section of SECTION_ORDER) {
    const items = buckets.get(section);
    if (items && items.length > 0) out.push({ section, items });
  }
  return out;
}
