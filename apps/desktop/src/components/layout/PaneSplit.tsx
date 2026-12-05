import type { ReactElement, ReactNode, Ref } from "react";
import { CORNER } from "@/components/layout/corners";

export function PaneSplit({
  nav,
  ground,
  contentRef,
  children
}: {
  nav: ReactNode;
  ground?: ReactNode;
  contentRef?: Ref<HTMLElement>;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="grid grid-cols-[13.75rem_minmax(0,1fr)] flex-1 min-h-0 overflow-hidden bg-[var(--shell-bg)]">
      <aside
        {...CORNER.edge}
        className="flex flex-col min-h-0 min-w-0 overflow-hidden pb-3 [--surface-inset:var(--space-3)]"
      >
        {nav}
      </aside>
      <main
        ref={contentRef}
        className="col-start-2 row-start-1 relative isolate min-w-0 min-h-0 overflow-hidden my-[var(--stage-inset)] mr-[var(--stage-inset)] rounded-stage bg-bg shadow-[var(--stage-shadow)] focus-visible:outline-none"
        tabIndex={-1}
        autoFocus
      >
        {ground}
        <div className="relative h-full min-h-0">{children}</div>
      </main>
    </div>
  );
}
