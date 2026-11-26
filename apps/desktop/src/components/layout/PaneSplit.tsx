import type { ReactElement, ReactNode, Ref } from "react";
import "./pane-split.css";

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
    <div className="pane-split">
      <aside className="pane-split__nav">{nav}</aside>
      <main ref={contentRef} className="pane-split__content" tabIndex={-1} autoFocus>
        {children}
      </main>
    </div>
  );
}
