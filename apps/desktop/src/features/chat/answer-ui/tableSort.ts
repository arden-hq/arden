import type { ValueTable } from "@/lib/valueTable";
export const SORT_DIRECTION = { ascending: "ascending", descending: "descending" } as const;
export type SortDirection = (typeof SORT_DIRECTION)[keyof typeof SORT_DIRECTION];

const NUMBER = /^([+\-−]?)\s*[$€£¥]?\s*([+\-−]?)(\d[\d,]*(?:\.\d+)?|\.\d+)\s*[^\d]{0,12}$/;

const NEGATIVE_SIGNS: ReadonlySet<string | undefined> = new Set(["-", "−"]);

const MISSING = new Set(["", "—", "–", "-", "n/a", "na", "none"]);

type SortKey =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "missing" };

const SORT_KEY_KIND: ValueTable<SortKey["kind"]> = {
  number: "number",
  text: "text",
  missing: "missing"
};

const MISSING_KEY: SortKey = { kind: "missing" };

function sortKeyOf(cell: unknown): SortKey {
  if (typeof cell === "number")
    return Number.isFinite(cell) ? { kind: "number", value: cell } : MISSING_KEY;
  if (cell === null || cell === undefined) return MISSING_KEY;
  const text = String(cell).trim();
  if (MISSING.has(text.toLowerCase())) return MISSING_KEY;
  const match = NUMBER.exec(text);
  const digits = match?.[3];
  if (match !== null && digits !== undefined) {
    const sign = match[1] || match[2];
    const value = Number(digits.replaceAll(",", ""));
    if (Number.isFinite(value))
      return { kind: "number", value: NEGATIVE_SIGNS.has(sign) ? -value : value };
  }
  return { kind: "text", value: text };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const RANK = { number: 0, text: 1, missing: 2 } as const;

function compareKeys(left: SortKey, right: SortKey, sign: number): number {
  if (left.kind === SORT_KEY_KIND.number && right.kind === SORT_KEY_KIND.number)
    return sign * (left.value - right.value);
  if (left.kind === SORT_KEY_KIND.text && right.kind === SORT_KEY_KIND.text)
    return sign * collator.compare(left.value, right.value);
  return RANK[left.kind] - RANK[right.kind];
}

export function sortedRowOrder(cells: readonly unknown[], direction: SortDirection): number[] {
  const sign = direction === SORT_DIRECTION.ascending ? 1 : -1;
  return cells
    .map((cell, index) => ({ key: sortKeyOf(cell), index }))
    .sort((a, b) => compareKeys(a.key, b.key, sign) || a.index - b.index)
    .map((entry) => entry.index);
}
