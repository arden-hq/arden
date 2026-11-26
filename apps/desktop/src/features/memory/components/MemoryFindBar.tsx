import { afterFrames } from "@/lib/dom/schedule";
import { useCallback, useRef, useState, type RefObject } from "react";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { FindBar } from "@/components/ui/FindBar";
import { clearFindRanges, collectFindRanges, paintFindRanges } from "@/lib/dom/findHighlights";
import { useOnMount } from "@/lib/react/useOnMount";

export function MemoryFindBar({
  scrollerRef
}: {
  scrollerRef: RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [total, setTotal] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(
    (value: string, nextActive: number) => {
      const root = scrollerRef.current;
      const ranges = root ? collectFindRanges(root, value.trim()) : [];
      const bounded = ranges.length
        ? ((nextActive % ranges.length) + ranges.length) % ranges.length
        : 0;
      setTotal(ranges.length);
      setActive(bounded);
      const current = ranges[bounded];
      paintFindRanges(ranges, current);
      if (current) {
        const el = current.startContainer.parentElement;
        el?.scrollIntoView({ block: "center" });
      }
    },
    [scrollerRef]
  );

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setTotal(0);
    setActive(0);
    clearFindRanges();
  }, []);

  useOnMount(() => () => clearFindRanges());

  useShortcut("findInMemory", (event) => {
    event.preventDefault();
    setOpen(true);
    afterFrames(1, () => inputRef.current?.select());
    return true;
  });

  if (!open) return null;

  return (
    <FindBar
      label="Find in note"
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        refresh(value, 0);
      }}
      count={{ active, total }}
      onStep={(delta) => refresh(query, active + delta)}
      onClose={close}
      inputRef={inputRef}
    />
  );
}
