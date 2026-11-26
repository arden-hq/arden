import type { ReactNode } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import "@/components/layout/menu-list.css";

export function MenuList({
  children,
  foot
}: {
  children: ReactNode;
  foot?: ReactNode;
}): React.JSX.Element {
  return (
    <>
      <div className="menu-list">
        <EdgeScroll className="menu-list__rows scroll-thin">{children}</EdgeScroll>
      </div>
      {foot === undefined ? null : (
        <div className="menu-list__foot" role="none">
          {foot}
        </div>
      )}
    </>
  );
}
