import type { ReactNode, Ref } from "react";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import "./rail-list.css";

const RAIL_HEAD_KIND = { search: "search", heading: "heading", controls: "controls" } as const;
type RailHeadKind = (typeof RAIL_HEAD_KIND)[keyof typeof RAIL_HEAD_KIND];

type Heading = {
  kind: typeof RAIL_HEAD_KIND.heading;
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
  kind: Exclude<RailHeadKind, typeof RAIL_HEAD_KIND.heading>;
  children: ReactNode;
  swapKey?: string;
};

export function RailPlaceHead({
  content,
  end,
  ref,
  barRef,
  density = RAIL_HEAD_KIND.heading
}: {
  content: Heading | Controls;
  end?: LineEnd | undefined;
  ref?: Ref<HTMLDivElement> | undefined;
  barRef?: Ref<HTMLDivElement> | undefined;
  density?: Exclude<RailHeadKind, typeof RAIL_HEAD_KIND.search>;
}): ReactNode {
  const heading = content.kind === RAIL_HEAD_KIND.heading ? content : undefined;
  const clickable = heading?.onClick !== undefined;
  const Tag = clickable ? "button" : "div";
  return (
    <div ref={ref} className="rail-place-head" data-kind={content.kind} data-density={density}>
      <div
        ref={barRef}
        className="rail-place-head__bar"
        {...endMarks(end ?? { kind: "value", node: undefined })}
        data-escape-scope={content.kind === RAIL_HEAD_KIND.search ? "" : undefined}
      >
        {heading === undefined ? (
          <div
            className="rail-place-head__content"
            key={content.kind === RAIL_HEAD_KIND.heading ? undefined : content.swapKey}
          >
            {content.kind === RAIL_HEAD_KIND.heading ? undefined : content.children}
          </div>
        ) : (
          <Tag
            className="rail-place-head__heading"
            {...(clickable ? { type: "button" as const } : {})}
            onClick={heading.onClick}
            aria-current={heading.current ? "page" : undefined}
            title={heading.hint}
          >
            <span className="rail-place-head__mark" {...heading.markData} aria-hidden>
              {heading.mark}
            </span>
            <span className="rail-place-head__text">
              <b>{heading.title}</b>
              {heading.detail !== undefined && (
                <small data-tone={heading.detailTone}>{heading.detail}</small>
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
    <div className="rail-content" data-kind={kind}>
      {children}
    </div>
  );
}

export function RailActions({ children }: { children: ReactNode }): ReactNode {
  return <div className="rail-actions">{children}</div>;
}
