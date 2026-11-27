import type { ReactNode } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

export function MenuList({
  children,
  foot
}: {
  children: ReactNode;
  foot?: ReactNode;
}): React.JSX.Element {
  return (
    <>
      <div className="relative">
        <EdgeScroll className="max-h-[calc(8*var(--control-size-sm))] overflow-y-auto scroll-thin">
          {children}
        </EdgeScroll>
      </div>
      {foot === undefined ? null : (
        <div
          className="flex flex-row justify-between mt-1 pt-1 border-t border-line [&>.menu-row]:w-auto"
          role="none"
        >
          {foot}
        </div>
      )}
    </>
  );
}
