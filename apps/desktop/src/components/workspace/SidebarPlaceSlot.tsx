import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => slot;

export function SidebarPlaceSlot({ label }: { readonly label: string }): React.JSX.Element {
  const attach = useCallback((element: HTMLDivElement | null) => {
    slot = element;
    for (const listener of listeners) listener();
  }, []);
  return <div ref={attach} className="sidebar-place-slot" aria-label={label} role="region" />;
}

export function SidebarPlacePortal({
  children
}: {
  readonly children: ReactNode;
}): React.ReactPortal | null {
  const target = useSyncExternalStore(subscribe, read, read);
  return target ? createPortal(children, target) : null;
}
