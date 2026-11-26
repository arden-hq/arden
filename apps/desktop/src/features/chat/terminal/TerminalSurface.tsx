import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { UserTerminalBridge, UserTerminalSnapshot } from "@/lib/desktop/userTerminal";
import { connectTerminalStream } from "@/features/chat/lib/terminalStream";
import { userErrorText } from "@/lib/format/userErrorText";
import { followTerminalTheme, type TerminalThemeFollower } from "@/features/chat/lib/terminalTheme";
import "@xterm/xterm/css/xterm.css";
import { useMutationState } from "@/hooks/useMutationState";
import { InlineError } from "@/components/ui/InlineError";
import { useSubscription } from "@/lib/react/useSubscription";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";

export function TerminalSurface({
  bridge,
  terminal,
  active
}: {
  bridge: UserTerminalBridge;
  terminal: UserTerminalSnapshot;
  active: boolean;
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const visibility = useRef<((active: boolean) => void) | undefined>(undefined);
  const { error, fail: setError } = useMutationState();
  const [exitCode, setExitCode] = useState<number | undefined>(
    terminal.state.kind === "exited" ? terminal.state.exitCode : undefined
  );
  const { id, sessionId } = terminal;
  const attaching = useLatest(terminal);
  useSubscription(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let visible = false;
    let exited = attaching.current.state.kind === "exited";
    let accessible = false;
    let instance:
      | { term: Terminal; fit: FitAddon; theme: TerminalThemeFollower; dispose: () => void }
      | undefined;
    const fail = (cause: unknown) => {
      if (!disposed) setError(userErrorText(cause));
    };
    const resize = () => {
      if (!visible || !instance || !element.clientWidth || !element.clientHeight) return;
      instance.fit.fit();
      if (!exited) void bridge.resize(id, instance.term.cols, instance.term.rows).catch(fail);
    };
    // Parsing stays live: programs can wait for terminal-generated replies.
    // Only the presentation work follows visibility.
    const ensureTerminal = () => {
      if (instance) return instance.term;
      const term = new Terminal({
        cols: attaching.current.cols,
        rows: attaching.current.rows,
        fontFamily: getComputedStyle(element).getPropertyValue("--mono").trim() || "monospace",
        fontSize: 13,
        lineHeight: 1.25,
        cursorBlink: false,
        scrollback: 10_000,
        screenReaderMode: accessible && visible,
        disableStdin: exited,
        allowProposedApi: false
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(element);
      const theme = followTerminalTheme({
        element,
        active: visible,
        apply: (theme) => {
          term.options.theme = theme;
        }
      });
      const input = term.onData((data) => {
        if (!exited) void bridge.write(id, data).catch(fail);
      });
      term.attachCustomKeyEventHandler((event) => {
        if ((event.ctrlKey || event.metaKey) && event.code === "Backquote") return false;
        if (event.metaKey && (event.key === "c" || event.key === "v")) return false;
        if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c") {
          if (event.type === "keydown" && term.hasSelection()) {
            void navigator.clipboard.writeText(term.getSelection()).catch(fail);
          }
          return false;
        }
        return true;
      });
      instance = {
        term,
        fit,
        theme,
        dispose: () => {
          theme.dispose();
          input.dispose();
          term.dispose();
        }
      };
      return term;
    };
    const observer = new ResizeObserver(resize);
    visibility.current = (active) => {
      visible = active;
      observer.disconnect();
      instance?.theme.setActive(active);
      if (instance) instance.term.options.screenReaderMode = accessible && active;
      if (!active) return;
      const term = ensureTerminal();
      observer.observe(element);
      resize();
      if (document.activeElement?.getAttribute("role") !== "tab") term.focus();
    };
    const unsubscribe = connectTerminalStream({
      bridge,
      sessionId,
      id,
      write: (data) => {
        if (data.length > 0) ensureTerminal().write(data);
      },
      onExit: (code) => {
        exited = true;
        setExitCode(code);
        if (instance) instance.term.options.disableStdin = true;
      },
      onError: fail
    });
    const accessibility = bridge.onAccessibilityChange((enabled) => {
      accessible = enabled;
      if (instance) instance.term.options.screenReaderMode = enabled && visible;
    });
    void bridge
      .accessibility()
      .then((enabled) => {
        if (disposed) return;
        accessible = enabled;
        if (instance) instance.term.options.screenReaderMode = enabled && visible;
      })
      .catch(fail);
    return () => {
      disposed = true;
      visibility.current = undefined;
      unsubscribe();
      accessibility();
      observer.disconnect();
      instance?.dispose();
    };
  }, [bridge, id, sessionId, setError]);
  useMirror(active, (shown) => visibility.current?.(shown), {
    restartOn: [bridge, id, sessionId]
  });
  return (
    <div
      className="chat-terminal__surface"
      hidden={!active}
      role="tabpanel"
      id={`terminal-panel-${id}`}
      aria-label={terminal.cwd}
    >
      <div ref={host} className="chat-terminal__emulator" />
      {error && (
        <NoticeSlot kind="terminal">
          <InlineError>{error}</InlineError>
        </NoticeSlot>
      )}
      {exitCode !== undefined && (
        <NoticeSlot kind="terminal">
          <InlineError tone="muted">
            Shell exited ({exitCode}). Open a new terminal to continue.
          </InlineError>
        </NoticeSlot>
      )}
    </div>
  );
}
