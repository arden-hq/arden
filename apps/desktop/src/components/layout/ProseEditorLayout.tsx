import type { ReactElement, ReactNode } from "react";
import { Stack } from "./Layout";

export function ProseEditorLayout({
  tabs,
  meta,
  hint,
  actions,
  children
}: {
  tabs: ReactNode;
  meta: ReactNode;
  hint: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="min-h-0 grid grid-rows-[auto_minmax(0,1fr)_auto]">
      <div className="px-5 pb-3 flex items-center gap-2">
        {tabs}
        <Stack row nowrap push>
          {meta}
        </Stack>
      </div>
      <div className="relative min-h-0 bg-[var(--panel)]">{children}</div>
      <footer className="py-3 pr-4 pl-5 flex items-center justify-end gap-2">
        <span className="mr-auto text-muted text-metadata font-medium leading-[var(--leading-metadata)]">
          {hint}
        </span>
        {actions}
      </footer>
    </div>
  );
}
