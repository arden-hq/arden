export type InspectMode = "control" | "icon" | "element";

export function resolveInspectTarget(el: Element, mode: InspectMode): Element {
  switch (mode) {
    case "control":
      return (
        el.closest(
          "button, a[href], input, textarea, select, [role='button'], [role='tab'], [role='menuitem']"
        ) ??
        el.closest("svg") ??
        el
      );
    case "icon":
      return (
        el.closest("svg") ??
        Array.from(el.querySelectorAll("svg")).find((svg) => {
          for (let node: Element | null = svg; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.opacity === "0" || style.visibility === "hidden" || style.display === "none")
              return false;
            if (node === el) break;
          }
          return true;
        }) ??
        el
      );
    case "element":
      return el;
  }
}
