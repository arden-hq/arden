import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useEffect, useEffectEvent, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { attempt } from "@arden-hq/std/attempt";
import { terminalInputApi, terminalOutputApi, type SessionTerminal } from "@/api/terminals";
import { recordTerminalInput } from "@/stores/arden-terminals";
import { userErrorText } from "@/lib/format/userErrorText";
import { followTerminalTheme } from "@/features/chat/lib/terminalTheme";
import "@xterm/xterm/css/xterm.css";
import { useMutationState } from "@/hooks/useMutationState";
import { InlineError } from "@/components/ui/InlineError";

const OUTPUT_POLL_MS = 300;

export function ArdenTerminalSurface({
  sessionId,
  terminal,
  active,
  working,
  onStop
}: {
  sessionId: string;
  terminal: SessionTerminal;
  active: boolean;
  working: boolean;
  onStop: () => void;
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<Terminal | undefined>(undefined);
  const cursor = useRef(0);
  const { error, fail: setError } = useMutationState();
  const running = terminal.state === "running";
  const typing = running && !working && terminal.tty;
  const { id } = terminal;
  const canType = useEffectEvent(() => typing);
  const onKeys = useEffectEvent((data: string) => {
    if (!canType()) return;
    recordTerminalInput(sessionId, terminal, data);
    void terminalInputApi(sessionId, id, data).then(
      (response) => {
        if (response.status === "stdin_closed")
          setError("This command was started without input. Only Stop reaches it.");
      },
      (cause: unknown) => setError(userErrorText(cause))
    );
  });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const term = new Terminal({
      fontFamily: getComputedStyle(element).getPropertyValue("--mono").trim() || "monospace",
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: false,
      convertEol: true,
      scrollback: 10_000,
      allowProposedApi: false
    });
    instance.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    const theme = followTerminalTheme({
      element,
      apply: (theme) => {
        term.options.theme = theme;
      }
    });
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    });
    observer.observe(element);
    const input = term.onData((data) => onKeys(data));
    term.attachCustomKeyEventHandler((event) => {
      if ((event.ctrlKey || event.metaKey) && event.code === "Backquote") return false;
      if (event.metaKey && (event.key === "c" || event.key === "v")) return false;
      return true;
    });
    cursor.current = 0;
    return () => {
      input.dispose();
      theme.dispose();
      observer.disconnect();
      term.dispose();
      instance.current = undefined;
    };
  }, [sessionId, id]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pull = async () => {
      await attempt(() => terminalOutputApi(sessionId, id, cursor.current))
        .then((next) => {
          if (stopped) return;
          if (next.start > cursor.current && cursor.current > 0)
            instance.current?.write("\r\n[earlier output dropped]\r\n");
          if (next.output.length > 0) instance.current?.write(next.output);
          cursor.current = next.cursor;
        })
        .catch((cause: unknown) => {
          if (!stopped) setError(userErrorText(cause));
        })
        .finally(() => {
          if (!stopped && running) timer = setTimeout(() => void pull(), OUTPUT_POLL_MS);
        });
    };
    void pull();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, running, sessionId, id, setError]);

  useEffect(() => {
    if (instance.current) instance.current.options.disableStdin = !typing;
    if (active && typing) instance.current?.focus();
  }, [active, typing]);

  return (
    <div
      className="chat-terminal__surface"
      hidden={!active}
      role="tabpanel"
      id={`arden-terminal-panel-${id}`}
      aria-label={terminal.command}
    >
      <div ref={host} className="chat-terminal__emulator" />
      <div className="chat-terminal__status">
        <span>{statusLine(terminal, working)}</span>
        {running && (
          <button type="button" className="chat-terminal__stop" onClick={onStop}>
            Stop
          </button>
        )}
      </div>
      {error && (
        <NoticeSlot kind="terminal">
          <InlineError>{error}</InlineError>
        </NoticeSlot>
      )}
    </div>
  );
}

function statusLine(terminal: SessionTerminal, working: boolean): string {
  if (terminal.state === "exited")
    return terminal.exit_code === null ? "Stopped." : `Exited with code ${terminal.exit_code}.`;
  if (working) return "Arden is using this command. You can type once it's done.";
  return terminal.tty
    ? "Arden is idle. What you type goes with your next message."
    : "Arden is idle. This command was started without input, so only Stop reaches it.";
}
