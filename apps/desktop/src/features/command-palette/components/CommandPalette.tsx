import { useState } from "react";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useViewStore } from "@/stores/view";
import { Palette } from "@/components/ui/Palette";
import { PaletteBody } from "@/features/command-palette/components/PaletteBody";
import type { Crumb } from "@/lib/menu/commandEntries/types";
import { canDismissTopBlockingOverlay, hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useDepsChanged } from "@/hooks/useDepsChanged";

export function CommandPalette(): React.JSX.Element {
  const open = useViewStore((s) => s.paletteOpen);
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

  const openChanged = useDepsChanged([open]);
  if (openChanged && open) {
    setQuery("");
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
