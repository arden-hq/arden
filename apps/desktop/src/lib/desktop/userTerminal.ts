export type UserTerminalSnapshot = {
  id: string;
  sessionId: string;
  cwd: string;
  cols: number;
  rows: number;
  output: string;
  cursor: number;
  state: { kind: "running" } | { kind: "exited"; exitCode: number };
};

export type UserTerminalEvent =
  | { type: "data"; id: string; data: string; start: number; cursor: number }
  | { type: "exit"; id: string; exitCode: number };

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
