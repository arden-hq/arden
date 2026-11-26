import type { ReactElement, ReactNode } from "react";
import "./detail-text.css";

export function DetailCrumb({ children }: { children: ReactNode }): ReactElement {
  return <div className="detail-crumb">{children}</div>;
}

export function DetailIntro({ children }: { children: ReactNode }): ReactElement {
  return <div className="detail-intro">{children}</div>;
}

export function DetailSummary({ children }: { children: ReactNode }): ReactElement {
  return <p className="detail-summary">{children}</p>;
}

export function DetailNote({ children }: { children: ReactNode }): ReactElement {
  return <p className="detail-note">{children}</p>;
}

const META_TEXT_TAG = { p: "p", span: "span", time: "time" } as const;
type MetaTextTag = (typeof META_TEXT_TAG)[keyof typeof META_TEXT_TAG];

export function MetaText({
  as = META_TEXT_TAG.span,
  id,
  dateTime,
  children
}: {
  as?: MetaTextTag;
  id?: string | undefined;
  dateTime?: string | undefined;
  children: ReactNode;
}): ReactElement {
  const Tag = as;
  return (
    <Tag id={id} className="meta-text" dateTime={as === META_TEXT_TAG.time ? dateTime : undefined}>
      {children}
    </Tag>
  );
}

export function RunSummary({ children }: { children: ReactNode }): ReactElement {
  return <span className="run-summary">{children}</span>;
}
