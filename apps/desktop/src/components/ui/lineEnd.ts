import type { ReactNode } from "react";

export type EndKind = "icon" | "text" | "value" | "switch" | "chevron";

export type LineEnd = {
  readonly kind: EndKind;
  readonly node: ReactNode;
  readonly place?: LineEndPlace | undefined;
};

type LineEndPlace = "beside" | "over";

export function endMarks(end: LineEnd | undefined): {
  readonly "data-end"?: EndKind;
  readonly "data-end-over"?: "";
} {
  if (end === undefined) return {};
  return end.place === "over"
    ? { "data-end": end.kind, "data-end-over": "" }
    : { "data-end": end.kind };
}
