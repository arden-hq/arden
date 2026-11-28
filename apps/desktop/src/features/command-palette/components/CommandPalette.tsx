import { useState } from "react";
import { Palette } from "@/components/ui/Palette";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { canDismissTopBlockingOverlay, hasBlockingOverlay } from "@/lib/dom/overlayStack";
import type { Crumb } from "@/lib/menu/commandEntries/types";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useViewStore } from "@/stores/view";
import { PaletteBody } from "./PaletteBody";

export function CommandPalette(): React.JSX.Element {
  const opened = useViewStore((s) => s.palette);
  const open = opened !== null;
  const close = useViewStore((s) => s.closePalette);
  const togglePalette = useViewStore((s) => s.togglePalette);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);

  useShortcut("commandPalette", (e) => {
    e.preventDefault();
    const blocked = hasBlockingOverlay();
    if (!open && blocked && !canDismissTopBlockingOverlay()) return true;
    togglePalette();
    return true;
  });

  useShortcut("findInAllChats", (e) => {
    if (!open && hasBlockingOverlay()) return false;
    e.preventDefault();
    togglePalette();
    return true;
  });

  if (useDepsChanged([opened]) && opened !== null) {
    setQuery(opened.query);
    setIndex(0);
    setCrumbs([]);
  }

  return (
    <Palette open={open} onClose={close} label="Command palette" kind="command">
      <PaletteBody
        query={query}
        setQuery={setQuery}
        index={index}
        setIndex={setIndex}
        crumbs={crumbs}
        setCrumbs={setCrumbs}
        onClose={close}
      />
    </Palette>
  );
}
