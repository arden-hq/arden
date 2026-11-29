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
  return (
    <div
      ref={attach}
      className="flex min-h-0 flex-1 flex-col [&>*]:flex [&>*]:min-h-0 [&>*]:flex-1 [&>*]:flex-col"
      aria-label={label}
      role="region"
    />
  );
}

export function SidebarPlacePortal({
  children
}: {
  readonly children: ReactNode;
}): React.ReactPortal | null {
  const target = useSyncExternalStore(subscribe, read, read);
  return target ? createPortal(children, target) : null;
}
