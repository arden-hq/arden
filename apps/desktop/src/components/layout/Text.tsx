import type { ReactElement, ReactNode } from "react";
import "./text.css";

type TextSize = "display" | "figure" | "title" | "body" | "label" | "note" | "detail" | "meta";

type TextTone = "ink" | "soft" | "muted" | "bad";

type TextWrap = "balance" | "pretty" | "clip";

export function Text({
  as: Tag = "p",
  size,
  tone,
  wrap,
  tabular = false,
  label,
  fill = false,
  live = false,
  status = false,
  id,
  children
}: {
  as?: "h1" | "h3" | "p" | "span" | "div";
  size: TextSize;
  tone: TextTone;
  wrap?: TextWrap;
  tabular?: boolean;
  label?: string;
  fill?: boolean;
  live?: boolean;
  status?: boolean;
  id?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Tag
      id={id}
      aria-label={label}
      className="text"
      data-text={size}
      data-tone={tone}
      data-wrap={wrap}
      data-tabular={tabular || undefined}
      data-fill={fill || undefined}
      aria-live={live ? "polite" : undefined}
      role={status ? "status" : undefined}
    >
      {children}
    </Tag>
  );
}
