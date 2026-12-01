import clsx from "clsx";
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
  if (heading?.detailTone === "live") detailToneClass = "text-[color:var(--accent-ink)]";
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
        className={clsx(
          "[--line-inset-end:var(--rail-end-inset)] [--line-end-min:0px] [--end-control:var(--control-size-md)] flex items-center gap-[var(--rail-lead-gap)] rounded-control",
          content.kind === "heading" && "h-[var(--rail-space-height)] pe-[var(--line-pad-end)]",
          content.kind === "controls" && "h-[var(--control-size-md)] pe-[var(--line-pad-end)]",
          content.kind === "search" && "h-[var(--control-size-md)] px-0"
        )}
        {...endMarks(end ?? { kind: "value", node: undefined })}
        data-escape-scope={content.kind === "search" ? "" : undefined}
      >
        {heading === undefined ? (
          <div
            className="grid grid-cols-[minmax(0,1fr)] min-w-0 flex-1 [animation:railBarContent_var(--motion-snap)_var(--smooth-out)_var(--motion-fast)_backwards] motion-reduce:animate-none [&>*]:w-auto [&>*]:min-w-0 [&>*]:ms-[max(0px,calc(var(--rail-label-inset)-var(--hang-start)))] [&>*]:me-[max(0px,calc(var(--rail-end-inset)-var(--hang-end)))] [&>.contents>*]:w-auto [&>.contents>*]:min-w-0 [&>.contents>*]:ms-[max(0px,calc(var(--rail-label-inset)-var(--hang-start)))] [&>.contents>*]:me-[max(0px,calc(var(--rail-end-inset)-var(--hang-end)))]"
            key={content.kind === "heading" ? undefined : content.swapKey}
          >
            {content.kind === "heading" ? undefined : content.children}
          </div>
        ) : (
          <Tag
            className={clsx(
              "rail-place-head__heading [--rail-head-lead:var(--rail-lead-size)] [--rail-head-bearing:var(--row-glyph-bearing)] has-[[data-lane=dot]]:[--rail-head-lead:0.375rem] has-[[data-lane=dot]]:[--rail-head-bearing:0px] grid grid-cols-[calc(var(--rail-head-lead)+var(--rail-head-bearing))_minmax(0,1fr)] items-center gap-[var(--rail-lead-gap)] flex-1 min-w-0 h-full py-1.5 pe-0 ps-[calc(var(--rail-lead-inset)-var(--rail-head-bearing))] rounded-control text-start",
              clickable && "hover:bg-[var(--workspace-rail-hover-bg)]"
            )}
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
                  className={`truncate type-meta ${detailToneClass}`}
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
        kind === "state"
          ? "px-0 [&>.arden-callout]:[--callout-inset:var(--rail-label-inset)]"
          : "px-[var(--rail-label-inset)]"
      } ${kind === "loading" ? "[&>*]:p-0 [&>[role=status]]:grid [&>[role=status]]:gap-0.5" : ""}`}
      data-kind={kind}
    >
      {children}
    </div>
  );
}

export function RailActions({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="rail-actions [--row-rest-bg:var(--control-bg)] [--row-hover-bg:var(--control-hover-bg)] [--row-rest-shadow:var(--control-shadow)] [--row-ink:var(--muted)] [--row-hover-ink:var(--ink-soft)] relative flex flex-none items-center gap-1.5 pb-2 [&>:first-child]:flex-1 [&>:first-child]:min-w-0 [&>:first-child]:w-auto [&>:last-child]:flex-none">
      {children}
    </div>
  );
}
