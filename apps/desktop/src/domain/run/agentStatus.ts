import type { BackgroundAgentStatus } from "@/stores/activity-types";

const AGENT_STATUS = {
  running: { active: true, terminal: false, toasted: false },
  waiting: { active: true, terminal: false, toasted: false },
  cancel_requested: { active: true, terminal: false, toasted: false },
  completed: { active: false, terminal: true, toasted: true },
  failed: { active: false, terminal: true, toasted: true },
  cancelled: { active: false, terminal: true, toasted: true },
  interrupted: { active: false, terminal: true, toasted: false }
} as const satisfies Record<
  BackgroundAgentStatus,
  { readonly active: boolean; readonly terminal: boolean; readonly toasted: boolean }
>;

type AgentStatusWhere<Flag extends "active" | "terminal" | "toasted"> = {
  [Status in BackgroundAgentStatus]: (typeof AGENT_STATUS)[Status][Flag] extends true
    ? Status
    : never;
}[BackgroundAgentStatus];

export type TerminalAgentStatus = AgentStatusWhere<"terminal">;

export type ToastedAgentStatus = AgentStatusWhere<"toasted">;

function known(status: string): status is BackgroundAgentStatus {
  return Object.hasOwn(AGENT_STATUS, status);
}

export function parseAgentStatus(
  status: string | null | undefined
): BackgroundAgentStatus | undefined {
  return status != null && known(status) ? status : undefined;
}

export function isActiveAgentStatus(status: BackgroundAgentStatus): boolean {
  return AGENT_STATUS[status].active;
}

export function isTerminalAgentStatus(
  status: BackgroundAgentStatus
): status is TerminalAgentStatus {
  return AGENT_STATUS[status].terminal;
}

export function isToastedAgentStatus(status: string): status is ToastedAgentStatus {
  return known(status) && AGENT_STATUS[status].toasted;
}
