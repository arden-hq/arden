import { Button } from "@/components/ui/Button";
import { TabPanel } from "@/components/ui/TabPanels";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useRef } from "react";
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
import { useResizeObserver } from "@/lib/react/observeLayout";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useSubscription } from "@/lib/react/useSubscription";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";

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
  const fitting = useRef<FitAddon | undefined>(undefined);
  const instance = useRef<Terminal | undefined>(undefined);
  const visibility = useRef<((shown: boolean) => void) | undefined>(undefined);
  const cursor = useRef(0);
  const { error, fail: setError } = useMutationState();
  const running = terminal.state === "running";
  const typing = running && !working && terminal.tty;
  const { id } = terminal;
  const stdin = useLatest(typing);
  const onKeys = useLatest((data: string) => {
    if (!typing) return;
    recordTerminalInput(sessionId, terminal, data);
    void terminalInputApi(sessionId, id, data).then(
      (response) => {
        if (response.status === "stdin_closed")
          setError("This command was started without input. Only Stop reaches it.");
      },
      (cause: unknown) => setError(userErrorText(cause))
    );
  });

  useSubscription(() => {
    const element = host.current;
    if (!element) return;
    let dispose: (() => void) | undefined;
    const ensureTerminal = () => {
      if (dispose) return;
      const term = new Terminal({
        fontFamily: getComputedStyle(element).getPropertyValue("--mono").trim() || "monospace",
        fontSize: 13,
        lineHeight: 1.25,
        cursorBlink: false,
        convertEol: true,
        scrollback: 10_000,
        disableStdin: !stdin.current,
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
      fitting.current = fit;
      const input = term.onData((data) => onKeys.current(data));
      term.attachCustomKeyEventHandler((event) => {
        if ((event.ctrlKey || event.metaKey) && event.code === "Backquote") return false;
        if (event.metaKey && (event.key === "c" || event.key === "v")) return false;
        return true;
      });
      dispose = () => {
        input.dispose();
        theme.dispose();
        fitting.current = undefined;
        term.dispose();
        instance.current = undefined;
      };
    };
    visibility.current = (shown) => {
      if (!shown) return;
      ensureTerminal();
      if (element.clientWidth && element.clientHeight) fitting.current?.fit();
    };
    cursor.current = 0;
    return () => {
      visibility.current = undefined;
      dispose?.();
    };
  }, [sessionId, id]);
  useMirror(active, (shown) => visibility.current?.(shown), { restartOn: [sessionId, id] });
  useResizeObserver(host, () => {
    const element = host.current;
    if (element?.clientWidth && element.clientHeight) fitting.current?.fit();
  }, [sessionId, id]);

  usePollLoop(
    (signal) => async () => {
      await attempt(() => terminalOutputApi(sessionId, id, cursor.current))
        .then((next) => {
          if (signal.aborted) return;
          if (next.start > cursor.current && cursor.current > 0)
            instance.current?.write("\r\n[earlier output dropped]\r\n");
          if (next.output.length > 0) instance.current?.write(next.output);
          cursor.current = next.cursor;
        })
        .catch((cause: unknown) => {
          if (!signal.aborted) setError(userErrorText(cause));
        });
      return running ? OUTPUT_POLL_MS : null;
    },
    { enabled: active, restartOn: [running, sessionId, id, setError] }
  );

  useMirror(
    typing,
    (open) => {
      if (instance.current) instance.current.options.disableStdin = !open;
    },
    { restartOn: [active] }
  );
  useFocusWhen(active && typing, () => instance.current?.focus());

  return (
    <TabPanel
      kind="terminal"
      active={active}
      id={`arden-terminal-panel-${id}`}
      label={terminal.command}
    >
      <div ref={host} className="chat-terminal__emulator" />
      <div className="chat-terminal__status">
        <span>{statusLine(terminal, working)}</span>
        {running && (
          <Button variant="outline" size="xs" push onClick={onStop}>
            Stop
          </Button>
        )}
      </div>
      {error && (
        <NoticeSlot kind="terminal">
          <InlineError>{error}</InlineError>
        </NoticeSlot>
      )}
    </TabPanel>
  );
}

function statusLine(terminal: SessionTerminal, working: boolean): string {
  if (terminal.state === "exited")
    return terminal.exit.kind === "code" ? `Exited with code ${terminal.exit.code}.` : "Stopped.";
  if (working) return "Arden is using this command. You can type once it's done.";
  return terminal.tty
    ? "Arden is idle. What you type goes with your next message."
    : "Arden is idle. This command was started without input, so only Stop reaches it.";
}
