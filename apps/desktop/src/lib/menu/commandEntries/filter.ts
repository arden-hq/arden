import { UI_ROLE } from "@/stores/message-types";
import {
  SECTION_ORDER,
  type CommandEntry,
  COMMAND_ENTRY_SECTION
} from "@/lib/menu/commandEntries/types";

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

export function filterEntries(entries: CommandEntry[], query: string): CommandEntry[] {
  const q = query.trim().toLowerCase();
  let filtered: CommandEntry[];
  if (!q) {
    const HIDDEN_BY_DEFAULT = new Set(["session", "space", "automation"]);
    const acts = entries.filter((e) => !HIDDEN_BY_DEFAULT.has(e.section));
    const sess = entries.filter((e) => e.section === COMMAND_ENTRY_SECTION.session).slice(0, 6);
    filtered = [...acts, ...sess];
  } else {
    const tokens = q.split(/\s+/);
    filtered = entries.filter((e) => tokens.every((t) => e.search.includes(t)));
  }
  const sectionRank = new Map(SECTION_ORDER.map((s, i) => [s, i]));
  return filtered.sort((a, b) => {
    const sa = sectionRank.get(a.section) ?? SECTION_ORDER.length;
    const sb = sectionRank.get(b.section) ?? SECTION_ORDER.length;
    return sa - sb;
  });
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
