import { useRef, type ComponentPropsWithRef } from "react";
import { useElementBinding } from "@/lib/react/observeLayout";
import { useMergedRef } from "@/hooks/useMergedRef";
import { SCROLL_FADE, watchFade } from "@/components/ui/scrollFade";
import { CHAT_BOTTOM_READER } from "@/components/ui/chatBottomReader";
import { ROW_REACH } from "@/components/ui/ListRow";
import "@/components/layout/edge-scroll-looks.css";

const LOOK_CLASS: Record<EdgeScrollLook, string | undefined> = {
  plain: undefined,
  peek: "agent-chat-peek__scroll flex-1 min-h-0 overflow-y-auto",
  picker: "composer-picker-scroll scroll-thin",
  transcript: "board-chat__scroll",
  terminalHistory: "chat-agent-terminal__scroll",
  note: "mw-scroller scroll-thin min-w-0",
  conflict: "memory-edit-review__conflict grid min-w-0 flex-1 overflow-auto lg:grid-cols-2",
  navigation: "edge-scroll-navigation scroll-thin",
  rail: `sidebar-place__scroll workspace-rail__scroll ${ROW_REACH}`,
  memoryRail: `sidebar-place__scroll workspace-rail__scroll memory-place__scroll ${ROW_REACH}`,
  logBody: "edge-scroll-log scroll-frame__body",
  events: "edge-scroll-events",
  dockPage: "ask-dock__page",
  instructionsPreview: "edge-scroll-prose-preview",
  tabStrip: "browser-preview__tabs"
};

export function EdgeScroll({
  children,
  ref,
  horizontal = false,
  look = "plain",
  className,
  style,
  protect,
  ...props
}: ComponentPropsWithRef<"div"> & {
  horizontal?: boolean;
  look?: EdgeScrollLook;
  protect?: () => HTMLElement | undefined;
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null);
  const attach = useMergedRef(scroller, ref);
  useElementBinding(
    scroller,
    () => (scroller.current ? watchFade(scroller.current, { x: horizontal, protect }) : undefined),
    [horizontal, protect],
    { beforePaint: true }
  );
  const lookClass = [LOOK_CLASS[look], className].filter(Boolean).join(" ");
  return (
    <div
      ref={attach}
      className={lookClass ? `${SCROLL_FADE} ${lookClass}` : SCROLL_FADE}
      style={{
        ...(horizontal ? { ...style, overflowX: "auto" } : style),
        ...(look === "conflict" ? { gap: "var(--space-3)" } : undefined)
      }}
      {...(look === "transcript" ? CHAT_BOTTOM_READER : undefined)}
      {...props}
    >
      {children}
    </div>
  );
}

export type EdgeScrollLook =
  | "plain"
  | "peek"
  | "picker"
  | "transcript"
  | "terminalHistory"
  | "note"
  | "conflict"
  | "navigation"
  | "rail"
  | "memoryRail"
  | "logBody"
  | "events"
  | "dockPage"
  | "instructionsPreview"
  | "tabStrip";
