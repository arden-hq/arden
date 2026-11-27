import { BareButton } from "@/components/ui/Button";
import { after } from "@/lib/dom/schedule";
import { useRef, useState, type RefObject } from "react";
import { Portal } from "@/components/ui/Portal";
import { Reply } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import {
  replyToSelection,
  selectionReplyTarget,
  type SelectionReplyTarget
} from "@/features/chat/lib/selectionReply";
import { useEventListener } from "@/lib/react/useEventListener";

export function SelectionReplyPill({
  scrollRef
}: {
  scrollRef: RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const held = useRef<SelectionReplyTarget | null>(null);
  const pill = useRef<HTMLButtonElement>(null);
  useOverlayFootprint(pill, spot !== null);

  const place = (): void => {
    const target = selectionReplyTarget();
    if (!target) {
      held.current = null;
      setSpot(null);
      return;
    }
    const rects = target.range.getClientRects();
    const first = rects[0] ?? target.range.getBoundingClientRect();
    if (first.width === 0 && first.height === 0) {
      held.current = null;
      setSpot(null);
      return;
    }
    held.current = { range: target.range.cloneRange(), messageId: target.messageId };
    setSpot({ x: first.left, y: first.top });
  };
  const onSelectionChange = (): void => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) {
      held.current = null;
      setSpot(null);
    }
  };
  const onScroll = (event: Event): void => {
    if (held.current && event.target === scrollRef.current) place();
  };
  useEventListener(document, "mouseup", () => {
    after(0, place);
  });
  useEventListener(document, "selectionchange", onSelectionChange);
  useEventListener(document, "scroll", onScroll, { capture: true, passive: true });

  if (!spot) return null;
  const take = (): void => {
    const current = held.current;
    held.current = null;
    setSpot(null);
    replyToSelection(current);
  };
  const size = 30;
  const left = Math.min(Math.max(8, spot.x), window.innerWidth - size - 8);
  const top = Math.max(8, spot.y - size - 8);
  return (
    <Portal>
      <BareButton
        ref={pill}
        className="fixed z-[var(--z-sheet)] w-7.5 h-[var(--control-size-md)] grid place-items-center rounded-control text-ink bg-card shadow-[0_0_0_1px_var(--line-strong),var(--shadow-3),0_10px_30px_-10px_var(--shade-60)] cursor-default hover:bg-[color-mix(in_oklab,var(--card)_90%,var(--ink))] animate-fade-in"
        style={{ left, top }}
        title="Reply to these words"
        onMouseDown={(e) => e.preventDefault()}
        onClick={take}
      >
        <Reply aria-hidden size={ICON.MD} />
      </BareButton>
    </Portal>
  );
}
