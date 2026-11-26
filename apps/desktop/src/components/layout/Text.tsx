import type { ReactElement, ReactNode } from "react";
import "./text.css";

const TEXT_SIZE = {
  display: "display",
  figure: "figure",
  title: "title",
  body: "body",
  label: "label",
  note: "note",
  detail: "detail",
  meta: "meta"
} as const;
type TextSize = (typeof TEXT_SIZE)[keyof typeof TEXT_SIZE];

const TEXT_TONE = { ink: "ink", soft: "soft", muted: "muted", bad: "bad" } as const;
type TextTone = (typeof TEXT_TONE)[keyof typeof TEXT_TONE];

const TEXT_WRAP = { balance: "balance", pretty: "pretty", clip: "clip" } as const;
type TextWrap = (typeof TEXT_WRAP)[keyof typeof TEXT_WRAP];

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
