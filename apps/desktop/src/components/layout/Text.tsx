import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";

type TextSize = "display" | "figure" | "title" | "body" | "label" | "note" | "detail" | "meta";
type TextTone = "ink" | "soft" | "muted" | "bad";
type TextWrap = "balance" | "pretty" | "clip";

const TONE_CLASS: Record<TextTone, string> = {
  ink: "text-ink",
  soft: "text-ink-soft",
  muted: "text-muted",
  bad: "text-bad"
};

const WRAP_CLASS: Record<TextWrap, string> = {
  balance: "text-balance",
  pretty: "text-pretty",
  clip: "truncate"
};

const SIZE_CLASS: Record<TextSize, string> = {
  display: "[font:var(--type-display-title)]",
  figure:
    "font-semibold text-[var(--text-section)] leading-[var(--leading-body)] tracking-[var(--tracking-title)] tabular-nums",
  title: "font-medium text-sm leading-[var(--leading-label)]",
  body: "[font:var(--type-body)]",
  label: "[font:var(--type-label)]",
  note: "max-w-md font-normal text-sm leading-[var(--leading-reading)] [&>b]:font-medium [&>b]:text-ink-soft",
  detail: "max-w-lg font-normal text-sm leading-[var(--leading-body)]",
  meta: "[font:var(--type-meta)]"
};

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
      className={clsx(
        "my-0",
        TONE_CLASS[tone],
        SIZE_CLASS[size],
        wrap && WRAP_CLASS[wrap],
        tabular && "tabular-nums",
        fill && "flex-1 min-w-0"
      )}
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
