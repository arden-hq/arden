import { useCallback, useLayoutEffect, useRef, type RefCallback } from "react";
import { titleCase, type MenuEntry } from "@/lib/menu/model";
import { contextMenuBridge } from "@/lib/desktop/bridge";

/** Electron main builds the menu (text, links, images, editing) from what
 *  Chromium sees; it cannot tell a file link from a Task or a message. On the
 *  DOM contextmenu event — which reaches main before the native event for the
 *  same click — the renderer resolves the spot under the cursor into its own
 *  items and sends them over. */
type NativeMenuWireItem =
  | { readonly id: string; readonly label: string; readonly enabled?: boolean }
  | { readonly label: string; readonly submenu: readonly NativeMenuWireItem[] }
  | { readonly type: "separator" };

export type NativeMenuResolver = (target: Element) => readonly MenuEntry[] | null;

const owned = new WeakMap<Element, () => readonly MenuEntry[]>();

export function useNativeMenu<T extends Element>(
  build: (element: T) => readonly MenuEntry[]
): RefCallback<T> {
  const latest = useRef(build);
  useLayoutEffect(() => {
    latest.current = build;
  });
  return useCallback((element: T | null) => {
    if (!element) return;
    owned.set(element, () => latest.current(element));
    return () => {
      owned.delete(element);
    };
  }, []);
}

export const ownedItems: NativeMenuResolver = (target) => {
  for (let element: Element | null = target; element; element = element.parentElement) {
    const build = owned.get(element);
    if (build) return build();
  }
  return null;
};

export function installNativeContextMenu(resolvers: readonly NativeMenuResolver[]): () => void {
  const bridge = contextMenuBridge();
  if (!bridge) return () => {};
  let runs = new Map<string, () => void>();

  const wire = (items: readonly MenuEntry[]): NativeMenuWireItem[] =>
    items.flatMap((item): NativeMenuWireItem[] => {
      if ("type" in item) return item.type === "separator" ? [{ type: "separator" }] : [];
      if ("children" in item)
        return [{ label: titleCase(item.label), submenu: wire(item.children) }];
      const id = String(runs.size);
      runs.set(id, item.run);
      return [{ id, label: titleCase(item.label), enabled: !item.disabled }];
    });

  const onContextMenu = (event: MouseEvent): void => {
    runs = new Map();
    let items: readonly MenuEntry[] = [];
    if (event.target instanceof Element) {
      for (const resolve of resolvers) {
        const found = resolve(event.target);
        if (found) {
          items = found;
          break;
        }
      }
    }
    bridge.describe(wire(items));
  };
  const offCommand = bridge.onCommand((id) => runs.get(id)?.());
  document.addEventListener("contextmenu", onContextMenu, true);
  return () => {
    document.removeEventListener("contextmenu", onContextMenu, true);
    offCommand();
  };
}
