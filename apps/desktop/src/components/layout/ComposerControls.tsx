import type { JSX, ReactNode } from "react";
import { Toolbar } from "@/components/ui/Toolbar";

export function ComposerControls({
  start,
  children
}: {
  start: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className='composer-controls relative grid min-h-[calc(var(--control-size-md)+2*var(--composer-controls-inset))] flex-none p-[var(--composer-controls-inset)] [&_:is(.composer-toolbar-control,.board-composer\_\_send)]:flex-none [&>.toolbar[data-gap="sm"]]:[--toolbar-gap:var(--composer-controls-gap)]'>
      <Toolbar label="Composer" gap="sm" arrows>
        {start}
        <span className="composer-controls__space flex-1" />
        {children}
      </Toolbar>
    </div>
  );
}
