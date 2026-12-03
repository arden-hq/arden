import { useRef, type ComponentPropsWithRef } from "react";
import { useElementBinding } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { useMergedRef } from "@/hooks/useMergedRef";
import { SCROLL_FADE, watchFade } from "@/components/ui/scrollFade";
import { CHAT_BOTTOM_READER } from "@/components/ui/chatBottomReader";
import { ROW_REACH } from "@/components/ui/ListRow";

const LOOK_CLASS: Record<EdgeScrollLook, string | undefined> = {
  plain: undefined,
  peek: "overflow-x-clip flex-1 min-h-0 overflow-y-auto",
  picker: "max-h-80 overflow-y-auto scroll-thin",
  transcript: "board-chat__scroll",
  terminalHistory:
    "chat-agent-terminal__scroll flex-1 min-h-0 overflow-auto flex flex-col pt-0.5 px-4 pb-4 max-[600px]:px-2",
  note: "mw-scroller scroll-thin min-w-0",
  conflict: "min-h-0 grid min-w-0 flex-1 overflow-auto lg:grid-cols-2",
  navigation:
    "flex-1 py-2 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
  rail: `sidebar-place__scroll flex-1 min-h-0 overflow-y-auto pt-1 pb-4 [scrollbar-width:none] ${ROW_REACH}`,
  memoryRail: `sidebar-place__scroll flex-1 min-h-0 overflow-y-auto pt-1 pb-4 [scrollbar-width:none] memory-place__scroll ${ROW_REACH}`,
  logBody:
    "py-2.5 px-3 overflow-x-auto type-[11.5px/1.55_var(--mono)] text-ink-soft whitespace-pre select-text scroll-frame__body",
  events:
    "flex flex-col max-h-60 overflow-y-auto [--list-row-height:1.25rem] [--row-font-size:var(--text-metadata)]",
  dockPage: "ask-dock__page",
  instructionsPreview: "absolute inset-0 overflow-auto pt-4 px-5 pb-8",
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
  const protectRef = useLatest(protect);
  const hasProtect = protect !== undefined;
  useElementBinding(
    scroller,
    () =>
      scroller.current
        ? watchFade(scroller.current, {
            x: horizontal,
            protect: hasProtect ? () => protectRef.current?.() : undefined
          })
        : undefined,
    [horizontal, hasProtect],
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
