import type { ReactElement, ReactNode, Ref } from "react";

export function PaneSplit({
  nav,
  contentRef,
  children
}: {
  nav: ReactNode;
  contentRef?: Ref<HTMLElement>;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="grid grid-cols-[13.75rem_minmax(0,1fr)] flex-1 min-h-0 overflow-hidden">
      <aside className="flex flex-col min-h-0 min-w-0 overflow-hidden pb-3 bg-surface-sunken shadow-[inset_-1px_0_0_var(--edge)] [--surface-inset:var(--space-3)]">
        {nav}
      </aside>
      <main
        ref={contentRef}
        className="col-start-2 row-start-1 relative min-w-0 min-h-0 overflow-hidden focus-visible:outline-none"
        tabIndex={-1}
        autoFocus
      >
        {children}
      </main>
    </div>
  );
}
