import type { ReactNode, Ref } from "react";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import "./rail-list.css";

type RailHeadKind = "search" | "heading" | "controls";

type Heading = {
  kind: "heading";
  title: string;
  mark: ReactNode;
  markData?: Readonly<Record<`data-${string}`, string | undefined>>;
  detail?: ReactNode;
  detailTone?: "live" | "need" | undefined;
  onClick?: (() => void) | undefined;
  current?: boolean | undefined;
  hint?: string | undefined;
};

type Controls = {
  kind: Exclude<RailHeadKind, "heading">;
  children: ReactNode;
  swapKey?: string;
};

export function RailPlaceHead({
  content,
  end,
  ref,
  barRef,
  density = "heading"
}: {
  content: Heading | Controls;
  end?: LineEnd | undefined;
  ref?: Ref<HTMLDivElement> | undefined;
  barRef?: Ref<HTMLDivElement> | undefined;
  density?: Exclude<RailHeadKind, "search">;
}): ReactNode {
  const heading = content.kind === "heading" ? content : undefined;
  const clickable = heading?.onClick !== undefined;
  const Tag = clickable ? "button" : "div";
  let detailToneClass = "text-whisper";
  if (heading?.detailTone === "live") detailToneClass = "text-[var(--accent-ink)]";
  else if (heading?.detailTone === "need") detailToneClass = "text-warn";
  return (
    <div
      ref={ref}
      className={`rail-place-head relative flex-none pb-1.5 ${
        density === "heading" ? "min-h-[calc(var(--rail-space-height)+var(--space-1-5))]" : ""
      }`}
      data-kind={content.kind}
      data-density={density}
    >
      <div
        ref={barRef}
        className="rail-place-head__bar"
        {...endMarks(end ?? { kind: "value", node: undefined })}
        data-escape-scope={content.kind === "search" ? "" : undefined}
      >
        {heading === undefined ? (
          <div
            className="rail-place-head__content"
            key={content.kind === "heading" ? undefined : content.swapKey}
          >
            {content.kind === "heading" ? undefined : content.children}
          </div>
        ) : (
          <Tag
            className="rail-place-head__heading"
            {...(clickable ? { type: "button" as const } : {})}
            onClick={heading.onClick}
            aria-current={heading.current ? "page" : undefined}
            title={heading.hint}
          >
            <span
              className="grid [place-items:center_start] text-muted"
              {...heading.markData}
              aria-hidden
            >
              {heading.mark}
            </span>
            <span className="grid min-w-0">
              <b className="truncate text-ink text-[length:var(--text-lede)] font-semibold tracking-[var(--tracking-title)]">
                {heading.title}
              </b>
              {heading.detail !== undefined && (
                <small
                  className={`truncate [font:var(--type-meta)] ${detailToneClass}`}
                  data-tone={heading.detailTone}
                >
                  {heading.detail}
                </small>
              )}
            </span>
          </Tag>
        )}
        {end !== undefined && <EndSlot part="rail-place-head" end={end} />}
      </div>
    </div>
  );
}

export function RailContent({
  children,
  kind = "message"
}: {
  children: ReactNode;
  kind?: "message" | "state" | "loading";
}): ReactNode {
  return (
    <div
      className={`rail-content my-0 py-2.5 text-whisper text-[length:var(--text-label)] ${
        kind === "state" ? "px-0" : "px-[var(--rail-label-inset)]"
      } ${kind === "loading" ? "[&>*]:p-0 [&>[role=status]]:grid [&>[role=status]]:gap-0.5" : ""}`}
      data-kind={kind}
    >
      {children}
    </div>
  );
}

export function RailActions({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="rail-actions relative flex flex-none items-center gap-1.5 pb-2 [&>:first-child]:flex-1 [&>:first-child]:min-w-0 [&>:first-child]:w-auto [&>:last-child]:flex-none">
      {children}
    </div>
  );
}
