import { UI_ROLE } from "@/stores/types";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useRefReader } from "@/hooks/useRefReader";
import type { MenuEntry } from "@/lib/menu/model";
import { DocumentTabs } from "@/components/ui/DocumentTabs";
import { StatusMark } from "@/components/ui/StatusMark";
import { Toolbar } from "@/components/ui/Toolbar";
import { Spinner } from "@/components/ui/Spinner";
import { InlineError } from "@/components/ui/InlineError";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { dialogBridge, terminalBridge } from "@/lib/desktop/bridge";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Folder, Minus, Plus, Terminal } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { useStore } from "@/stores/index";
import type { UserTerminalBridge, UserTerminalSnapshot } from "@/lib/desktop/userTerminal";
import type { UiMessage } from "@/stores/types";
import { AgentTerminalPanel } from "./AgentTerminalPanel";
import { useAgentTerminalEntries, useAgentTerminalCount } from "./useAgentTerminalEntries";
import { TerminalSurface } from "./TerminalSurface";
import { ArdenTerminalSurface } from "./ArdenTerminalSurface";
import { closeTerminalApi, stopTerminalApi, type SessionTerminal } from "@/api/terminals";
import { refreshArdenTerminals, useArdenTerminalsStore } from "@/stores/arden-terminals";
import { takeTerminalInput, useTerminalInputStore } from "@/stores/terminal-input";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { copyText } from "@/lib/desktop/clipboard";
import { revealLocalPath } from "@/actions/localFiles";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { fileName } from "@/lib/navigation/fileLocation";
import "./terminal.css";
import { ICON } from "@/lib/theme/icons";

type Selected = { kind: "agent" } | { kind: "arden"; id: number } | { kind: "manual"; id: string };

function selectionOf(id: string): Selected {
  if (id.startsWith("arden-")) return { kind: "arden", id: Number(id.slice("arden-".length)) };
  if (id.startsWith("manual-")) return { kind: "manual", id: id.slice("manual-".length) };
  return { kind: "agent" };
}

function tabIdOf(
  selected: Selected,
  ardenId: number | undefined,
  manualId: string | undefined
): string | undefined {
  if (selected.kind === "arden") return ardenId === undefined ? undefined : `arden-${ardenId}`;
  if (selected.kind === "manual") return manualId === undefined ? undefined : `manual-${manualId}`;
  return "agent";
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; terminals: UserTerminalSnapshot[] }
  | { kind: "error"; message: string };

export default function TerminalDrawer({
  sessionId,
  visible,
  onHide
}: {
  sessionId: string;
  visible: boolean;
  onHide: () => void;
}): React.JSX.Element {
  const bridge = terminalBridge();
  return bridge ? (
    <ConnectedTerminalDrawer
      key={sessionId}
      bridge={bridge}
      sessionId={sessionId}
      visible={visible}
      onHide={onHide}
    />
  ) : (
    <NoticeSlot kind="terminal">
      <InlineError tone="muted">Terminal is available in the desktop app.</InlineError>
    </NoticeSlot>
  );
}

function ConnectedTerminalDrawer({
  bridge,
  sessionId,
  visible,
  onHide
}: {
  bridge: UserTerminalBridge;
  sessionId: string;
  visible: boolean;
  onHide: () => void;
}): React.JSX.Element {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selected, setSelected] = useState<Selected>({ kind: "agent" });
  const allArdenTerminals = useArdenTerminalsStore((store) =>
    store.sessionId === sessionId ? store.terminals : NO_TERMINALS
  );
  const ardenTerminals = allArdenTerminals.filter(
    (item) => item.state === "running" || (selected.kind === "arden" && selected.id === item.id)
  );
  const selectTitles = useMemo(() => titlesSelector(allArdenTerminals), [allArdenTerminals]);
  const titles = useStore(useShallow((store) => (visible ? selectTitles(store) : NO_TITLES)));
  const ardenWorking = useStore(
    (store) => store.currentSessionId === sessionId && store.currentRunId !== null
  );
  const ardenActive =
    selected.kind === "arden" ? ardenTerminals.find((item) => item.id === selected.id) : undefined;
  const ardenAction = async (
    action: (sessionId: string, id: number) => Promise<void>,
    id: number
  ) => {
    try {
      await action(sessionId, id);
    } catch (cause) {
      if (alive.current) setError(userErrorText(cause));
    }
    await refreshArdenTerminals(sessionId);
  };
  const historyVisible =
    visible &&
    (selected.kind === "agent" || (selected.kind === "arden" && ardenActive === undefined));
  const history = useAgentTerminalEntries(sessionId, historyVisible);
  const historyCount = useAgentTerminalCount(sessionId, visible);
  const { busy, error, run, fail: setError } = useMutationState();
  const [revision, setRevision] = useState(0);
  const [tabMenu, setTabMenu] = useState<(ContextMenuPosition & { id: string }) | null>(null);
  const alive = useRef(false);
  const creating = useRef(false);
  const exits = useRef(new Map<string, number>());
  const terminals = state.kind === "ready" ? state.terminals : [];
  const active =
    selected.kind === "manual"
      ? (terminals.find((item) => item.id === selected.id) ?? terminals[0])
      : undefined;

  useEffect(() => {
    alive.current = true;
    let current = true;
    const unsubscribe = bridge.onEvent((event) => {
      if (event.type !== "exit") return;
      exits.current.set(event.id, event.exitCode);
      setState((previous) =>
        previous.kind !== "ready"
          ? previous
          : {
              kind: "ready",
              terminals: previous.terminals.map((item) =>
                item.id !== event.id
                  ? item
                  : {
                      ...item,
                      state: { kind: "exited", exitCode: event.exitCode }
                    }
              )
            }
      );
    });
    void bridge.list(sessionId).then(
      (listed) => {
        if (!current) return;
        setState({
          kind: "ready",
          terminals: listed.map((item) => {
            const exitCode = exits.current.get(item.id);
            return exitCode === undefined ? item : { ...item, state: { kind: "exited", exitCode } };
          })
        });
      },
      (cause: unknown) => {
        if (current) setState({ kind: "error", message: userErrorText(cause) });
      }
    );
    return () => {
      current = false;
      alive.current = false;
      unsubscribe();
    };
  }, [bridge, sessionId, revision]);

  const openTerminal = async (chooseFolder: boolean, input?: string) => {
    if (creating.current) return;
    creating.current = true;
    const open = async () => {
      const cwd = chooseFolder
        ? await dialogBridge().pickDirectory()
        : startingDirectory(sessionId);
      if ((chooseFolder && !cwd) || !alive.current) return;
      const terminal = await bridge.open({
        sessionId,
        ...(cwd ? { cwd } : {}),
        cols: 100,
        rows: 24
      });
      if (!alive.current) {
        await bridge.close(terminal.id);
        return;
      }
      const exitCode = exits.current.get(terminal.id);
      const item: UserTerminalSnapshot =
        exitCode === undefined ? terminal : { ...terminal, state: { kind: "exited", exitCode } };
      setState((previous) => ({
        kind: "ready",
        terminals: [...(previous.kind === "ready" ? previous.terminals : []), item]
      }));
      setSelected({ kind: "manual", id: terminal.id });
      if (input !== undefined) typeWhenSettled(bridge, terminal, input);
    };
    await run(async () => {
      try {
        await open();
      } catch (cause) {
        if (alive.current) throw cause;
      }
    }).finally(() => {
      creating.current = false;
    });
  };
  const inputWaiting = useTerminalInputStore((store) => store.request?.sessionId === sessionId);
  const openWithInput = useEffectEvent(() => {
    const text = takeTerminalInput(sessionId);
    if (text !== undefined) void openTerminal(false, text);
  });
  useEffect(() => {
    if (inputWaiting && state.kind === "ready") openWithInput();
  }, [inputWaiting, state.kind]);
  const isAlive = useRefReader(alive);
  const closeTerminal = (id: string) =>
    closeShell({ bridge, alive: isAlive, setSelected, setState, setError }, id);

  const selectedTabId = tabIdOf(selected, ardenActive?.id, active?.id);

  return (
    <section className="chat-terminal" aria-label="Terminal">
      <Toolbar label="Terminal" chrome="terminal">
        <DocumentTabs
          label="Terminals"
          tabs={[
            {
              id: "agent",
              label: "History",
              panelId: "agent-terminal-panel",
              lead: <Terminal size={ICON.SM} aria-hidden />,
              trail:
                historyCount > 0 ? (
                  <StatusMark kind="word" tone="quiet">
                    {historyCount}
                  </StatusMark>
                ) : undefined
            },
            ...ardenTerminals.map((terminal) => ({
              id: `arden-${terminal.id}`,
              label: titles[terminal.tool_call_id] ?? commandLabel(terminal.command),
              title: terminal.command,
              panelId: `arden-terminal-panel-${terminal.id}`,
              lead: <Terminal size={ICON.SM} aria-hidden />,
              trail:
                terminal.state === "running" ? (
                  <StatusMark kind="dot" tone="ok" label="Running" />
                ) : (
                  <StatusMark kind="word" tone="quiet">
                    {exitLabel(terminal)}
                  </StatusMark>
                ),
              closeLabel: terminal.state === "running" ? "Stop and close" : "Close"
            })),
            ...terminals.map((terminal) => ({
              id: `manual-${terminal.id}`,
              label: fileName(terminal.cwd),
              title: terminal.cwd,
              panelId: `terminal-panel-${terminal.id}`,
              lead: <Terminal size={ICON.SM} aria-hidden />,
              trail:
                terminal.state.kind === "exited" ? (
                  <StatusMark kind="word" tone="quiet">
                    Exited
                  </StatusMark>
                ) : undefined,
              closeLabel: `Close terminal in ${fileName(terminal.cwd)}`
            }))
          ]}
          selectedId={selectedTabId}
          onSelect={(id) => setSelected(selectionOf(id))}
          onClose={(id) => {
            const target = selectionOf(id);
            if (target.kind === "arden") {
              if (selected.kind === "arden" && selected.id === target.id)
                setSelected({ kind: "agent" });
              void ardenAction(closeTerminalApi, target.id);
            } else if (target.kind === "manual") void closeTerminal(target.id);
          }}
          onMenu={(id, at) => {
            const target = selectionOf(id);
            if (target.kind === "manual") setTabMenu({ ...at, id: target.id });
          }}
        />
        <ContextMenu
          state={tabMenu}
          onClose={() => setTabMenu(null)}
          ariaLabel="Terminal actions"
          entries={terminalMenuEntries(terminals, tabMenu?.id, closeTerminal)}
        />
        <span className="chat-terminal__spacer" />
        <Button
          iconOnly
          title="New terminal"
          disabled={busy || state.kind !== "ready"}
          onClick={() => void openTerminal(false)}
        >
          <Plus size={ICON.MD} />
        </Button>
        <Button
          iconOnly
          title="New terminal in another folder"
          disabled={busy || state.kind !== "ready"}
          onClick={() => void openTerminal(true)}
        >
          <Folder size={ICON.MD} />
        </Button>
        <Button iconOnly title="Hide terminal" onClick={onHide}>
          <Minus size={ICON.MD} />
        </Button>
      </Toolbar>
      {error && (
        <NoticeSlot kind="terminal">
          <InlineError>{error}</InlineError>
        </NoticeSlot>
      )}
      {selected.kind === "manual" && state.kind === "loading" && (
        <EmptyLine centered className="chat-terminal__placeholder">
          <Spinner label="Loading terminals" />
        </EmptyLine>
      )}
      {state.kind === "error" && (
        <NoticeSlot kind="terminal-fill">
          <InlineError
            onRetry={() => {
              setState({ kind: "loading" });
              setRevision((value) => value + 1);
            }}
          >
            {state.message}
          </InlineError>
        </NoticeSlot>
      )}
      {selected.kind === "manual" && state.kind === "ready" && terminals.length === 0 && (
        <EmptyLine
          centered
          className="chat-terminal__placeholder"
          action={
            <Button disabled={busy} onClick={() => void openTerminal(false)}>
              {busy ? "Opening…" : "Open terminal"}
            </Button>
          }
        >
          No terminals.
        </EmptyLine>
      )}
      <div className="chat-terminal__content">
        <AgentTerminalPanel entries={history} visible={historyVisible} />
        {ardenTerminals.map((terminal) => (
          <ArdenTerminalSurface
            key={`arden-${terminal.id}`}
            sessionId={sessionId}
            terminal={terminal}
            active={visible && ardenActive?.id === terminal.id}
            working={ardenWorking}
            onStop={() => void ardenAction(stopTerminalApi, terminal.id)}
          />
        ))}
        {terminals.map((terminal) => (
          <TerminalSurface
            key={terminal.id}
            bridge={bridge}
            terminal={terminal}
            active={visible && active?.id === terminal.id}
          />
        ))}
      </div>
    </section>
  );
}

const NO_TITLES: Readonly<Record<string, string>> = {};
const NO_TERMINALS: ReadonlyArray<SessionTerminal> = [];

function titlesSelector(
  terminals: ReadonlyArray<SessionTerminal>
): (store: { messages: ReadonlyMap<string, UiMessage> }) => Record<string, string> {
  let messages: ReadonlyMap<string, UiMessage> | undefined;
  let titles: Record<string, string> = {};
  return (store) => {
    if (store.messages !== messages) {
      messages = store.messages;
      titles = callTitles(messages, terminals);
    }
    return titles;
  };
}

function callTitles(
  messages: ReadonlyMap<string, UiMessage>,
  terminals: ReadonlyArray<SessionTerminal>
): Record<string, string> {
  if (terminals.length === 0) return {};
  const wanted = new Set(terminals.map((item) => item.tool_call_id));
  const titles: Record<string, string> = {};
  for (const message of messages.values()) {
    if (message.role !== UI_ROLE.activity) continue;
    for (const item of message.activity.items) {
      const title = item.displayTitle?.trim();
      if (item.toolCallId !== undefined && title && wanted.has(item.toolCallId))
        titles[item.toolCallId] = title;
    }
  }
  return titles;
}

function commandLabel(command: string): string {
  const setup = /^(cd|export|echo|pwd|set|source|\.|true)$/;
  const steps = command
    .split(/&&|\|\||[;|\n]/)
    .map((step) =>
      step
        .trim()
        .split(/\s+/)
        .filter((word) => !/^\w+=/.test(word))
    )
    .filter((words) => words.length > 0);
  const step = steps.find((words) => !setup.test(words[0] ?? "")) ?? steps[0];
  if (step === undefined) return command;
  const program = (step[0] ?? "").split("/").at(-1) ?? "";
  const next = step[1];
  return next !== undefined && /^[a-z][\w:-]*$/i.test(next) ? `${program} ${next}` : program;
}

function exitLabel(terminal: SessionTerminal): string {
  return terminal.exit_code === null ? "Stopped" : `Exited ${terminal.exit_code}`;
}

function startingDirectory(sessionId: string): string | undefined {
  const arden = useArdenTerminalsStore.getState();
  return arden.sessionId === sessionId ? arden.terminals.at(-1)?.cwd : undefined;
}

interface CloseScope {
  readonly bridge: UserTerminalBridge;
  readonly alive: () => boolean;
  readonly setSelected: (update: (previous: Selected) => Selected) => void;
  readonly setState: (update: (previous: LoadState) => LoadState) => void;
  readonly setError: (message: string) => void;
}

async function closeShell(scope: CloseScope, id: string): Promise<void> {
  const { bridge, alive, setSelected, setState, setError } = scope;
  try {
    await bridge.close(id);
    if (alive())
      setSelected((previous) =>
        previous.kind === "manual" && previous.id === id ? { kind: "agent" } : previous
      );
    if (alive())
      setState((previous) =>
        previous.kind !== "ready"
          ? previous
          : {
              kind: "ready",
              terminals: previous.terminals.filter((item) => item.id !== id)
            }
      );
  } catch (cause) {
    if (alive()) setError(userErrorText(cause));
  }
}

function terminalMenuEntries(
  terminals: readonly UserTerminalSnapshot[],
  id: string | undefined,
  close: (id: string) => Promise<void>
): MenuEntry[] {
  const terminal = terminals.find((candidate) => candidate.id === id);
  if (!terminal) return [];
  return [
    { id: "copy-cwd", label: "Copy working directory", run: () => void copyText(terminal.cwd) },
    { id: "reveal", label: "Show in Finder", run: () => void revealLocalPath(terminal.cwd) },
    { id: "sep", type: "separator" },
    {
      id: "close-others",
      label: "Close other terminals",
      disabled: terminals.length < 2,
      run: () => {
        for (const other of terminals) if (other.id !== terminal.id) void close(other.id);
      }
    },
    { id: "close", label: "Close terminal", run: () => void close(terminal.id) }
  ];
}

const SHELL_SETTLE_MS = 150;
const SHELL_SETTLE_LIMIT_MS = 2_000;

function typeWhenSettled(
  bridge: UserTerminalBridge,
  terminal: UserTerminalSnapshot,
  text: string
): void {
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(quiet);
    clearTimeout(limit);
    unsubscribe();
    void bridge.write(terminal.id, text).catch(() => undefined);
  };
  const unsubscribe = bridge.onEvent((event) => {
    if (event.id !== terminal.id) return;
    if (event.type === "exit") {
      clearTimeout(quiet);
      clearTimeout(limit);
      unsubscribe();
      return;
    }
    clearTimeout(quiet);
    quiet = setTimeout(write, SHELL_SETTLE_MS);
  });
  const limit = setTimeout(write, SHELL_SETTLE_LIMIT_MS);
  if (terminal.output.length > 0) quiet = setTimeout(write, SHELL_SETTLE_MS);
}
