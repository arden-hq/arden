import type { ComputerStatus } from "@arden-hq/protocol/computer";

export const COMPUTER_STATUS_MODE = { ready: "ready", paused: "paused" } as const satisfies Record<
  string,
  ComputerStatus["mode"]
>;

export const COMPUTER_STATUS_ACTIVITY = {
  idle: "idle",
  observing: "observing",
  acting: "acting"
} as const satisfies Record<string, ComputerStatus["activity"]>;

export const COMPUTER_STATUS_OPERATION_DELIVERY = {
  background: "background",
  foreground: "foreground"
} as const;

export const COMPUTER_FEEDBACK_KIND = { target: "target", pointer: "pointer" } as const;

export const COMPUTER_SETUP_PERMISSIONS_KIND = {
  running: "running",
  idle: "idle",
  granted: "granted",
  failed: "failed"
} as const;

export const COMPUTER_SETUP_INSTALLATION_KIND = {
  unsupported: "unsupported",
  disabled: "disabled",
  downloading: "downloading",
  verifying: "verifying",
  waiting: "waiting",
  installed: "installed",
  failed: "failed"
} as const;
