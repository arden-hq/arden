const drawnBodies = new WeakMap<Element, string>();

const listedBody = (raw: string): string => (raw.endsWith("\n") ? raw.slice(0, -1) : raw);

export function trackDrawnBlock(element: Element | null, raw: string): void {
  if (element !== null) drawnBodies.set(element, listedBody(raw));
}

export function sameBodyBefore(element: Element, container: Element): number {
  const body = drawnBodies.get(element);
  let count = 0;
  for (const other of container.querySelectorAll("[data-answer-block]")) {
    if (other === element) break;
    if (drawnBodies.get(other) === body) count += 1;
  }
  return count;
}

export function blockOrdinal(
  bodies: readonly string[],
  raw: string,
  occurrence: number
): number | undefined {
  const body = listedBody(raw);
  let seen = 0;
  for (const [index, listed] of bodies.entries()) {
    if (listed !== body) continue;
    if (seen === occurrence) return index;
    seen += 1;
  }
  return undefined;
}
