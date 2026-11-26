export const USER_TERMINAL_STATE_KIND = { running: "running", exited: "exited" } as const;

export type UserTerminalSnapshot = {
  id: string;
  sessionId: string;
  cwd: string;
  cols: number;
  rows: number;
  output: string;
  cursor: number;
  state:
    | { kind: typeof USER_TERMINAL_STATE_KIND.running }
    | { kind: typeof USER_TERMINAL_STATE_KIND.exited; exitCode: number };
};

export const USER_TERMINAL_EVENT_TYPE = { data: "data", exit: "exit" } as const;

export type UserTerminalEvent =
  | {
      type: typeof USER_TERMINAL_EVENT_TYPE.data;
      id: string;
      data: string;
      start: number;
      cursor: number;
    }
  | { type: typeof USER_TERMINAL_EVENT_TYPE.exit; id: string; exitCode: number };

export type UserTerminalBridge = {
  open: (input: {
    sessionId: string;
    cwd?: string;
    cols: number;
    rows: number;
  }) => Promise<UserTerminalSnapshot>;
  list: (sessionId: string) => Promise<UserTerminalSnapshot[]>;
  write: (id: string, data: string) => Promise<void>;
  resize: (id: string, cols: number, rows: number) => Promise<void>;
  close: (id: string) => Promise<void>;
  accessibility: () => Promise<boolean>;
  onAccessibilityChange: (callback: (enabled: boolean) => void) => () => void;
  onEvent: (callback: (event: UserTerminalEvent) => void) => () => void;
};
