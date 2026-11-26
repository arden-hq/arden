import { CSS_DISPLAY, CSS_OPACITY, CSS_VISIBILITY } from "@/lib/dom/cssValues";
const INSPECT_MODE = { control: "control", icon: "icon", element: "element" } as const;
export type InspectMode = (typeof INSPECT_MODE)[keyof typeof INSPECT_MODE];

export function resolveInspectTarget(el: Element, mode: InspectMode): Element {
  switch (mode) {
    case INSPECT_MODE.control:
      return (
        el.closest(
          "button, a[href], input, textarea, select, [role='button'], [role='tab'], [role='menuitem']"
        ) ??
        el.closest("svg") ??
        el
      );
    case INSPECT_MODE.icon:
      return (
        el.closest("svg") ??
        Array.from(el.querySelectorAll("svg")).find((svg) => {
          for (let node: Element | null = svg; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (
              style.opacity === CSS_OPACITY.zero ||
              style.visibility === CSS_VISIBILITY.hidden ||
              style.display === CSS_DISPLAY.none
            )
              return false;
            if (node === el) break;
          }
          return true;
        }) ??
        el
      );
    case INSPECT_MODE.element:
      return el;
  }
}
