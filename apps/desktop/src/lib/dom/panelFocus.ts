export function focusHolds(field: HTMLElement, place: (field: HTMLElement) => void): boolean {
  window.focus();
  place(field);
  return document.hasFocus() && document.activeElement === field;
}
