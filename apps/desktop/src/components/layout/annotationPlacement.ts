import type { CSSProperties } from "react";

export type AnnotationBox =
  | { readonly x: number; readonly y: number }
  | {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

export function annotationPlacement(box: AnnotationBox): CSSProperties {
  const place = { left: `${box.x * 100}%`, top: `${box.y * 100}%` };
  return "width" in box
    ? { ...place, width: `${box.width * 100}%`, height: `${box.height * 100}%` }
    : place;
}

export type AnnotationSide =
  | "right"
  | "left"
  | "right-up"
  | "left-up"
  | "above"
  | "above-end"
  | "below"
  | "below-end";
