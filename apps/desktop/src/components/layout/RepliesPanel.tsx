import type { ReactNode, Ref } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import "./replies-panel.css";

export function RepliesPanel({
  ref,
  origin,
  children
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly origin: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div ref={ref} className="layout-replies" data-column="card">
      <p className="layout-replies__origin" title={origin}>
        {origin}
      </p>
      <EdgeScroll className="layout-replies__rows">{children}</EdgeScroll>
    </div>
  );
}

export function RepliesPanelItem({
  side,
  label,
  onOpen,
  children
}: {
  readonly side: "start" | "end";
  readonly label: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      className="layout-replies__item"
      data-side={side}
      aria-label={label}
      onClick={onOpen}
    >
      {children}
    </button>
  );
}

export function RepliesPanelText({ children }: { readonly children: ReactNode }): ReactNode {
  return <span className="layout-replies__text">{children}</span>;
}
