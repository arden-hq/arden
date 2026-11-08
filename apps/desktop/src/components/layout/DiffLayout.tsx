import type { ReactNode } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import type { DiffReviewLayout } from "@/components/ui/diffReviewTypes";
import "./diff-layout.css";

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
    >
      {heading && <header className="diff-layout__head">{heading}</header>}
      <div className="diff-layout__body">
        <EdgeScroll
          horizontal
          role="tabpanel"
          aria-label={contentLabel}
          className="diff-layout__scroll"
        >
          {children}
        </EdgeScroll>
      </div>
      {footer && <footer className="diff-layout__foot">{footer}</footer>}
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
    <section className="diff-layout__pane" aria-label={label}>
      <h2 className="diff-layout__label">{heading}</h2>
      {summary}
      <div className="diff-layout__document">{children}</div>
    </section>
  );
}
