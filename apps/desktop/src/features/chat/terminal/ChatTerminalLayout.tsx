import { Suspense, useRef, useState, type ReactNode } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { Spinner } from "@/components/ui/Spinner";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { terminalBridge } from "@/lib/desktop/bridge";
import {
  hasRunningArdenTerminal,
  refreshArdenTerminals,
  useArdenTerminalsStore
} from "@/stores/arden-terminals";
import { useTerminalInputStore, useTerminalToggleStore } from "@/stores/terminal-input";
import "./terminal.css";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";

const TERMINAL_POLL_MS = 2_000;

const TerminalDrawer = lazyComponent(() =>
  import("./TerminalDrawer").then((module) => module.default)
);

export function ChatTerminalLayout({
  sessionId,
  children
}: {
  sessionId: string | null;
  children: ReactNode;
}): React.JSX.Element {
  const [mountedSession, setMountedSession] = useState<string | undefined>(undefined);
  const [expandedSession, setExpandedSession] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(280);
  const section = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; height: number } | undefined>(undefined);
  const visible = sessionId !== null && expandedSession === sessionId;
  const available = sessionId !== null && !!terminalBridge();
  const inputWaiting = useTerminalInputStore(
    (state) => sessionId !== null && state.request?.sessionId === sessionId
  );
  if (inputWaiting && available && sessionId !== null && !visible) {
    setMountedSession(sessionId);
    setExpandedSession(sessionId);
  }
  const hide = () => {
    setExpandedSession(undefined);
  };
  const toggle = () => {
    if (!available || !sessionId) return;
    if (visible) {
      hide();
      return;
    }
    setMountedSession(sessionId);
    setExpandedSession(sessionId);
  };
  const palettePresses = useTerminalToggleStore((state) => state.presses);
  const [seenPresses, setSeenPresses] = useState(palettePresses);
  if (palettePresses !== seenPresses) {
    setSeenPresses(palettePresses);
    toggle();
  }
  const polling = useArdenTerminalsStore(
    (state) => sessionId !== null && hasRunningArdenTerminal(state, sessionId)
  );
  useAsyncWork(() => {
    if (sessionId !== null) void refreshArdenTerminals(sessionId);
  }, [sessionId]);
  useVisibilityPoll(
    () => (sessionId === null ? undefined : refreshArdenTerminals(sessionId)),
    sessionId !== null && polling ? TERMINAL_POLL_MS : null,
    { runNow: false, restartOn: [sessionId] }
  );
  useShortcut("toggleTerminal", (event) => {
    if (!available) return false;
    event.preventDefault();
    toggle();
    return true;
  });
  const maximum = () => Math.max(160, (section.current?.clientHeight ?? 600) * 0.65);
  const resize = (next: number) => {
    setHeight(Math.round(Math.max(160, Math.min(maximum(), next))));
  };
  const separator = useRef<HTMLDivElement>(null);
  useAfterLayout(() => {
    separator.current?.setAttribute("aria-valuemax", String(Math.round(maximum())));
  });
  return (
    <section ref={section} className="board-chat board-chat--terminal-layout" aria-label="Chat">
      {children}
      {sessionId !== null && mountedSession === sessionId && (
        <div className="chat-terminal-dock" hidden={!visible} style={{ height }}>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize terminal"
            tabIndex={0}
            ref={separator}
            aria-valuemin={160}
            aria-valuenow={height}
            className="chat-terminal-resize"
            onPointerDown={(event) => {
              drag.current = { y: event.clientY, height };
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={(event) => {
              if (drag.current) resize(drag.current.height + drag.current.y - event.clientY);
            }}
            onPointerUp={() => {
              drag.current = undefined;
            }}
            onLostPointerCapture={() => {
              drag.current = undefined;
            }}
            onDoubleClick={() => resize(280)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home")
                return;
              event.preventDefault();
              resize(event.key === "Home" ? 280 : height + (event.key === "ArrowUp" ? 24 : -24));
            }}
          />
          <Suspense
            fallback={
              <EmptyLine centered className="chat-terminal__placeholder">
                <Spinner label="Loading terminal" />
              </EmptyLine>
            }
          >
            <TerminalDrawer sessionId={sessionId} visible={visible} onHide={hide} />
          </Suspense>
        </div>
      )}
    </section>
  );
}
