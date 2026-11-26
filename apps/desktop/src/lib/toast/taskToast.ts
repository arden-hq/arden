import { isToastedAgentStatus, type ToastedAgentStatus } from "@/domain/run/agentStatus";
import { MOTION } from "@/lib/motion/tokens";
import type { AppDestination } from "@/api/navigation";
import type { BackgroundAgent } from "@/stores/background-agent-domain";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export const TOAST_LIFETIME_MS = MOTION.toastLifetime * 1_000;

export const TOAST_VISIBLE = 3;

export type ToastTerminalStatus = ToastedAgentStatus;
export type ToastStatus = ToastTerminalStatus | "info";

export const TOAST_TARGET_KIND = {
  session: "session",
  automation: "automation",
  destination: "destination"
} as const;

type ToastTarget =
  | { kind: typeof TOAST_TARGET_KIND.session; sessionId: string }
  | { kind: typeof TOAST_TARGET_KIND.automation; taskId?: string }
  | { kind: typeof TOAST_TARGET_KIND.destination; destination: AppDestination };

export interface Toast {
  id: string;
  title: string;
  detail?: string | undefined;
  status: ToastStatus;
  target: ToastTarget;
}

export function isTerminalStatus(status: string): status is ToastTerminalStatus {
  return isToastedAgentStatus(status);
}

export function backgroundAgentToast(
  agent: BackgroundAgent,
  currentSessionId: string | null
): Toast | null {
  if (!isTerminalStatus(agent.status)) return null;
  if (agent.status === BACKGROUND_AGENT_STATUS.completed) return null;
  if (agent.sessionId === currentSessionId) return null;
  return {
    id: `bg:${agent.sessionId}:${agent.taskId}`,
    title: agent.command,
    status: agent.status,
    target: { kind: "session", sessionId: agent.sessionId }
  };
}

const AUTOMATION_FAILED_DETAIL = "Didn’t finish. Open it to see what happened.";

export function automationToast(args: {
  taskId: string;
  name: string | null;
  failed: boolean;
  runSessionId: string | null;
  automationsOpen: boolean;
}): Toast | null {
  if (args.automationsOpen) return null;
  if (!args.failed) return null;
  return {
    id: `auto:${args.taskId}`,
    title: args.name ?? "An automation",
    detail: AUTOMATION_FAILED_DETAIL,
    status: "failed",
    target:
      args.runSessionId === null
        ? { kind: "automation", taskId: args.taskId }
        : { kind: "session", sessionId: args.runSessionId }
  };
}
