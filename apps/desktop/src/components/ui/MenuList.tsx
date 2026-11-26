import type { ReactNode } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

export function MenuList({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="chat-pages-menu__scroll">
      <EdgeScroll className="chat-pages-menu__list scroll-thin">{children}</EdgeScroll>
    </div>
  );
}
