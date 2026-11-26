import { useCallback, type ReactNode } from "react";
import { CHAT_GAP_CSS, type ChatGapKind } from "@/features/chat/lib/chatVirtualizer";
import type { ScrollEngine } from "@/lib/dom/scrollEngineTypes";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";

export function ChatRow({
  rowKey,
  gap,
  joinAbove,
  joinBelow,
  observe,
  children
}: {
  readonly rowKey: string;
  readonly gap: ChatGapKind;
  readonly joinAbove: boolean;
  readonly joinBelow: boolean;
  readonly observe: ScrollEngine["observe"];
  readonly children: ReactNode;
}): React.JSX.Element {
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      observe(rowKey, node);
      if (node === null) return;
      const stop = observeChatSurfaceBoundaries(node);
      return () => {
        stop();
        observe(rowKey, null);
      };
    },
    [observe, rowKey]
  );
  return (
    <div
      ref={attach}
      data-scroll-key={rowKey}
      data-gap={gap}
      data-join-above={joinAbove || undefined}
      data-join-below={joinBelow || undefined}
      className="chat-row"
      style={{ marginTop: CHAT_GAP_CSS[gap] }}
    >
      {children}
    </div>
  );
}
