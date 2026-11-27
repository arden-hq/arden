import type { ReactNode, Ref } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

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
    <div
      ref={ref}
      className="layout-replies flex-1 flex flex-col gap-1 min-h-0 [[data-paged]_&]:pb-[calc(var(--ask-dock-foot-bottom)+var(--control-size-sm)+var(--space-2))]"
      data-column="card"
    >
      <p className="flex-none truncate [font:var(--type-meta)] text-whisper" title={origin}>
        {origin}
      </p>
      <EdgeScroll className="[--hang-start:var(--column-room)] [--hang-end:var(--column-room)] flex flex-col gap-2.5 min-h-0 py-1.5 px-[var(--column-room)]">
        {children}
      </EdgeScroll>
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
      className={`flex min-w-0 text-start cursor-pointer ${
        side === "end" ? "justify-end" : "justify-start"
      }`}
      data-side={side}
      aria-label={label}
      onClick={onOpen}
    >
      {children}
    </button>
  );
}

export function RepliesPanelText({ children }: { readonly children: ReactNode }): ReactNode {
  return <span className="block">{children}</span>;
}
