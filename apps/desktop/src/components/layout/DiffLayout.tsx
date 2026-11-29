import type { ReactNode } from "react";
import clsx from "clsx";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import type { DiffReviewLayout } from "@/components/ui/diffReviewTypes";

export function DiffLayout({
  layout,
  bare,
  reducedMotion,
  label,
  contentLabel,
  heading,
  footer,
  children
}: {
  layout: DiffReviewLayout;
  bare: boolean;
  reducedMotion: boolean;
  label: string;
  contentLabel: string;
  heading: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      data-diff-review
      data-layout={layout}
      data-frame={bare ? "bare" : "framed"}
      data-motion={reducedMotion ? "reduced" : "standard"}
      aria-label={label}
      className={clsx(
        "flex flex-col h-full min-h-0 min-w-0 overflow-hidden",
        !bare && "border border-line rounded-panel bg-bg-main"
      )}
    >
      {heading && (
        <header
          className={clsx(
            "flex flex-none flex-wrap items-center gap-3 [&>:has(.diff-file-header)]:min-w-0 [&>:has(.diff-file-header)]:flex-[1_1_14rem] [&>:last-child:not(:has(.diff-file-header))]:ms-auto",
            bare ? "pb-2" : "py-2.5 px-4 bg-surface"
          )}
        >
          {heading}
        </header>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] flex-1 min-h-0 min-w-0">
        <EdgeScroll
          horizontal
          role="tabpanel"
          aria-label={contentLabel}
          className="min-h-0 min-w-0 overflow-auto [&_.diff-layout\_\_pending]:p-4"
        >
          {children}
        </EdgeScroll>
      </div>
      {footer && (
        <footer className="flex flex-none flex-wrap items-center gap-2 py-2.5 px-4 bg-surface [&>:first-child]:ms-auto">
          {footer}
        </footer>
      )}
    </section>
  );
}

export function DiffColumns({
  layout,
  reducedMotion,
  children
}: {
  layout: DiffReviewLayout;
  reducedMotion: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      data-rendered-prose-diff
      data-layout={layout}
      data-motion={reducedMotion ? "reduced" : "standard"}
      className={clsx(
        "grid min-w-0 bg-bg-main",
        layout === "split" ? "grid-cols-2" : "grid-cols-[minmax(0,1fr)]",
        reducedMotion && "transition-none"
      )}
    >
      {children}
    </div>
  );
}

export function DiffPane({
  label,
  heading,
  summary,
  children
}: {
  label: string;
  heading: ReactNode;
  summary: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      className="flex flex-col min-w-0 p-4 [&>*+*]:mt-3 [&>.diff-layout\_\_summary]:grid [&>.diff-layout\_\_summary]:gap-1.5 [&>.diff-layout\_\_summary]:ps-3 [&>.diff-layout\_\_summary+.diff-layout\_\_document]:mt-4"
      aria-label={label}
    >
      <h2 className="my-0 text-muted text-metadata font-semibold">{heading}</h2>
      {summary}
      <div className="diff-layout__document min-w-0">{children}</div>
    </section>
  );
}
