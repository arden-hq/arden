import { findTextRanges } from "@arden-hq/protocol/views";

const FIND = "find";
const FIND_ACTIVE = "find-active";

function highlightable(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

export function collectFindRanges(root: Node, query: string): Range[] {
  if (!query.trim()) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const [start, end] of findTextRanges(node.textContent ?? "", query)) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  return ranges;
}

export function paintFindRanges(ranges: readonly Range[], active: Range | undefined): void {
  if (!highlightable()) return;
  CSS.highlights.set(FIND, new Highlight(...ranges));
  if (active) CSS.highlights.set(FIND_ACTIVE, new Highlight(active));
  else CSS.highlights.delete(FIND_ACTIVE);
}

export function clearFindRanges(): void {
  if (!highlightable()) return;
  CSS.highlights.delete(FIND);
  CSS.highlights.delete(FIND_ACTIVE);
}
