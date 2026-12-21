import { create } from "zustand";
import { listSessionTerminalsApi, type SessionTerminal } from "@/api/terminals";

const TERMINAL_INPUT_KEY: Readonly<Record<"carriageReturn" | "interrupt" | "delete", string>> = {
  carriageReturn: "\r",
  interrupt: "\u0003",
  delete: "\u007f"
};

interface TypedInput {
  readonly command: string;
  readonly entries: ReadonlyArray<string>;
  readonly pending: string;
}

interface ArdenTerminalsState {
  readonly sessionId: string | null;
  readonly terminals: ReadonlyArray<SessionTerminal>;
  readonly typed: Readonly<Record<string, Readonly<Record<number, TypedInput>>>>;
}

export const useArdenTerminalsStore = create<ArdenTerminalsState>(() => ({
  sessionId: null,
  terminals: [],
  typed: {}
}));

const sameTerminals = (
  a: ReadonlyArray<SessionTerminal>,
  b: ReadonlyArray<SessionTerminal>
): boolean =>
  a.length === b.length &&
  a.every((item, index) => {
    const other = b[index];
    return other !== undefined && JSON.stringify(item) === JSON.stringify(other);
  });

let refreshSeq = 0;
let activeSessionId: string | null = null;

export function setActiveTerminalSession(sessionId: string | null): void {
  activeSessionId = sessionId;
  refreshSeq += 1;
  useArdenTerminalsStore.setState((state) => {
    if (sessionId === null) {
      return state.sessionId === null && state.terminals.length === 0
        ? state
        : { sessionId: null, terminals: [] };
    }
    return state.sessionId === sessionId ? state : { sessionId, terminals: [] };
  });
  if (sessionId !== null) void refreshArdenTerminals(sessionId);
}

export async function refreshArdenTerminals(sessionId: string): Promise<void> {
  if (sessionId !== activeSessionId) return;
  const seq = ++refreshSeq;
  let terminals: SessionTerminal[];
  try {
    terminals = await listSessionTerminalsApi(sessionId);
  } catch {
    return;
  }
  if (seq !== refreshSeq || sessionId !== activeSessionId) return;
  useArdenTerminalsStore.setState((state) => {
    if (state.sessionId === sessionId)
      return sameTerminals(state.terminals, terminals) ? state : { terminals };
    return { sessionId, terminals };
  });
}

export function hasRunningArdenTerminal(state: ArdenTerminalsState, sessionId: string): boolean {
  return state.sessionId === sessionId && state.terminals.some((item) => item.state === "running");
}

export function recordTerminalInput(
  sessionId: string,
  terminal: SessionTerminal,
  data: string
): void {
  useArdenTerminalsStore.setState((state) => {
    const chat = state.typed[sessionId] ?? {};
    let current: TypedInput = chat[terminal.id] ?? {
      command: terminal.command,
      entries: [],
      pending: ""
    };
    for (const key of data) {
      if (key === TERMINAL_INPUT_KEY.carriageReturn) {
        current = {
          ...current,
          entries: [...current.entries, current.pending || "⏎"],
          pending: ""
        };
      } else if (key === TERMINAL_INPUT_KEY.interrupt) {
        current = {
          ...current,
          entries: [...current.entries, ...(current.pending ? [current.pending] : []), "⌃C"],
          pending: ""
        };
      } else if (key === TERMINAL_INPUT_KEY.delete) {
        current = { ...current, pending: current.pending.slice(0, -1) };
      } else if (key >= " ") {
        current = { ...current, pending: current.pending + key };
      }
    }
    return { typed: { ...state.typed, [sessionId]: { ...chat, [terminal.id]: current } } };
  });
}

export function typedTerminalNote(
  typed: ArdenTerminalsState["typed"],
  sessionId: string
): string | undefined {
  const lines = Object.values(typed[sessionId] ?? {}).flatMap((input) => {
    const keys = [...input.entries, ...(input.pending ? [input.pending] : [])];
    return keys.length === 0
      ? []
      : [`I typed ${keys.map((key) => `\`${key}\``).join(", ")} into \`${input.command}\`.`];
  });
  return lines.length === 0 ? undefined : lines.join("\n");
}

export function dropTypedTerminalInput(sessionId: string): void {
  useArdenTerminalsStore.setState((state) => {
    const { [sessionId]: _dropped, ...rest } = state.typed;
    return { typed: rest };
  });
}

export function takeTypedTerminalNote(sessionId: string): string | undefined {
  const note = typedTerminalNote(useArdenTerminalsStore.getState().typed, sessionId);
  if (note !== undefined) dropTypedTerminalInput(sessionId);
  return note;
}
