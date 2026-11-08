function blanksIn(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>("[data-blank]")];
}

function selectContents(node: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

export function jumpToBlank(el: HTMLElement, direction: "next" | "previous"): boolean {
  const blanks = blanksIn(el);
  if (blanks.length === 0) return false;
  const sel = window.getSelection();
  const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  const anchor = range?.startContainer ?? null;
  const inside = anchor ? blanks.findIndex((blank) => blank.contains(anchor)) : -1;
  const step = direction === "next" ? 1 : -1;
  if (inside >= 0) {
    const neighbour = blanks[(inside + step + blanks.length) % blanks.length];
    if (neighbour) selectContents(neighbour);
    return true;
  }
  const after = range ? blanks.filter((blank) => range.comparePoint(blank, 0) > 0) : blanks;
  const before = range
    ? blanks.filter((blank) => range.comparePoint(blank, blank.childNodes.length) < 0)
    : [];
  const target = direction === "next" ? (after[0] ?? blanks[0]) : (before.at(-1) ?? blanks.at(-1));
  if (target) selectContents(target);
  return true;
}

export function holdForBlank(
  el: HTMLElement,
  held: HTMLElement | undefined
): HTMLElement | undefined {
  const unfilled = blanksIn(el).filter((blank) => blank.textContent === blank.dataset.blank);
  const first = unfilled[0];
  if (first === undefined) return undefined;
  const anchor = window.getSelection()?.anchorNode ?? null;
  if (held !== undefined && unfilled.includes(held) && anchor !== null && held.contains(anchor))
    return undefined;
  const target = unfilled.find((blank) => anchor !== null && blank.contains(anchor)) ?? first;
  selectContents(target);
  return target;
}

export function selectFirstBlank(el: HTMLElement): void {
  const first = blanksIn(el)[0];
  if (first) {
    selectContents(first);
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}
