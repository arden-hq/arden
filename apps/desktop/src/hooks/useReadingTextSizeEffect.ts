import { useMirror } from "@/lib/react/useMirror";
import { useStore, type ReadingTextSize } from "@/stores";
import { READING_TEXT_SIZE } from "@/stores/pref-types";

export const READING_TEXT_SIZES: { id: ReadingTextSize; label: string }[] = [
  { id: "small", label: "Small" },
  { id: "default", label: "Default" },
  { id: "large", label: "Large" }
];

export function useReadingTextSizeEffect(): void {
  const readingTextSize = useStore((s) => s.prefs.readingTextSize);

  useMirror(readingTextSize, (size) => {
    const root = document.documentElement;
    if (size === READING_TEXT_SIZE.default) delete root.dataset.readingSize;
    else root.dataset.readingSize = size;
  });
}
