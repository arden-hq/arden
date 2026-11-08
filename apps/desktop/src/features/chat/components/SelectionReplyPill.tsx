import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Reply } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { useOverlayFootprint } from "@/lib/dom/overlayStack";
import {
  replyToSelection,
  selectionReplyTarget,
  type SelectionReplyTarget
} from "@/features/chat/lib/selectionReply";

export function SelectionReplyPill({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const held = useRef<SelectionReplyTarget | null>(null);
  const pill = useRef<HTMLButtonElement>(null);
  useOverlayFootprint(pill, spot !== null);

  useEffect(() => {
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
    const onMouseUp = (): void => {
      window.setTimeout(place, 0);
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
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [scrollRef]);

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
  return createPortal(
    <button
      ref={pill}
      type="button"
      className="board-selection-reply animate-fade-in"
      style={{ left, top }}
      title="Reply to these words"
      onMouseDown={(e) => e.preventDefault()}
      onClick={take}
    >
      <Reply aria-hidden size={ICON.MD} />
    </button>,
    document.body
  );
}
