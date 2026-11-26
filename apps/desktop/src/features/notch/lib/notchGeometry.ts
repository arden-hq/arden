import { isRecord } from "@arden-hq/std/json";
import type { NotchGeometry } from "@/components/layout/NotchShape";

export function parseNotchGeometry(value: unknown): NotchGeometry | undefined {
  if (!isRecord(value)) return undefined;
  const { notchWidth, notchHeight } = value;
  if (typeof notchWidth !== "number" || typeof notchHeight !== "number") return undefined;
  if (!(notchWidth > 0) || !(notchHeight > 0)) return undefined;
  return { notchWidth, notchHeight };
}
