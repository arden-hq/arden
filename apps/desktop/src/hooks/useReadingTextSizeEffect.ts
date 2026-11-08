import { useEffect } from "react";
import { useStore, type ReadingTextSize } from "@/stores";

export const READING_TEXT_SIZES: { id: ReadingTextSize; label: string }[] = [
  { id: "small", label: "Small" },
  { id: "default", label: "Default" },
  { id: "large", label: "Large" }
];

export function useReadingTextSizeEffect(): void {
  const readingTextSize = useStore((s) => s.prefs.readingTextSize);

  useEffect(() => {
    const root = document.documentElement;
    if (readingTextSize === "default") delete root.dataset.readingSize;
    else root.dataset.readingSize = readingTextSize;
  }, [readingTextSize]);
}
