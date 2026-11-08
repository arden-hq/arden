export function keepFocusInDockCard(button: HTMLElement): void {
  button.closest<HTMLElement>(".ask-dock__card")?.focus({ preventScroll: true });
}
