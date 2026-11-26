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
