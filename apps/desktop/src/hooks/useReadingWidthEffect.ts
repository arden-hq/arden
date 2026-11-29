import { useMirror } from "@/lib/react/useMirror";
import { useStore, type ReadingWidth } from "@/stores";

export const READING_WIDTHS: {
  id: ReadingWidth;
  label: string;
  measure: string;
  textMeasure: string;
}[] = [
  { id: "narrow", label: "Narrow", measure: "38.75rem", textMeasure: "40.625rem" },
  { id: "default", label: "Default", measure: "47.5rem", textMeasure: "40.625rem" },
  { id: "roomy", label: "Roomy", measure: "55rem", textMeasure: "none" },
  { id: "wider", label: "Wide", measure: "63rem", textMeasure: "none" },
  { id: "wide", label: "Widest", measure: "72rem", textMeasure: "none" }
];

export function useReadingWidthEffect(): void {
  const readingWidth = useStore((s) => s.prefs.readingWidth);

  useMirror(readingWidth, (width) => {
    const rung = READING_WIDTHS.find((w) => w.id === width) ?? READING_WIDTHS[1];
    if (rung === undefined) return;
    const root = document.documentElement;
    root.style.setProperty("--reading-width", rung.measure);
    root.style.setProperty("--chat-text-width", rung.textMeasure);
  });
}
