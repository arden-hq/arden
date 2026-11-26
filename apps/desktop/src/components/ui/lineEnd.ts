import type { ReactNode } from "react";

export type EndKind = "icon" | "text" | "value" | "switch" | "chevron";

export type LineEnd = {
  readonly kind: EndKind;
  readonly node: ReactNode;
  readonly place?: LineEndPlace | undefined;
};

const LINE_END_PLACE = { beside: "beside", over: "over" } as const;
type LineEndPlace = (typeof LINE_END_PLACE)[keyof typeof LINE_END_PLACE];

export function endMarks(end: LineEnd | undefined): {
  readonly "data-end"?: EndKind;
  readonly "data-end-over"?: "";
} {
  if (end === undefined) return {};
  return end.place === LINE_END_PLACE.over
    ? { "data-end": end.kind, "data-end-over": "" }
    : { "data-end": end.kind };
}
