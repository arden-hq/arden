import { CSS_VISIBILITY } from "@/lib/dom/cssValues";
export function findPlace(name: string): HTMLElement | undefined {
  for (const element of document.querySelectorAll<HTMLElement>(
    `[data-tour~="${CSS.escape(name)}"]`
  )) {
    if (isVisible(element)) return element;
  }
  return undefined;
}

function isVisible(element: HTMLElement): boolean {
  if (element.closest("[inert], [aria-hidden='true']")) return false;
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight &&
    getComputedStyle(element).visibility !== CSS_VISIBILITY.hidden
  );
}

const held = new Map<string, number>();

export function ringPlace(name: string, seconds: number): void {
  const element = findPlace(name);
  if (!element) return;
  element.setAttribute("data-ring", "");
  window.clearTimeout(held.get(name));
  held.set(
    name,
    window.setTimeout(() => {
      held.delete(name);
      element.removeAttribute("data-ring");
    }, seconds * 1000)
  );
}
