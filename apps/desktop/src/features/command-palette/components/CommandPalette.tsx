import { Palette } from "@/components/ui/Palette";
import { canDismissTopBlockingOverlay, hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useViewStore } from "@/stores/view";
import { PaletteBody } from "./PaletteBody";

export function CommandPalette(): React.JSX.Element {
  const opened = useViewStore((s) => s.palette);
  const open = opened !== null;
  const close = useViewStore((s) => s.closePalette);
  const togglePalette = useViewStore((s) => s.togglePalette);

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

  return (
    <Palette open={open} onClose={close} label="Command palette" kind="command">
      <PaletteBody opened={opened} onClose={close} />
    </Palette>
  );
}
