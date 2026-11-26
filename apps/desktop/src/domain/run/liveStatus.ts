import type { ActivityItem } from "@/stores";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";
import type { RunWork } from "@/components/ui/RunDotLoader";
import { activityItemStatus } from "@/domain/activity/agent";

export const LIVE_STEP = {
  reading: "reading",
  thinking: "thinking",
  working: "working",
  reconnecting: "reconnecting"
} as const;

type LiveStep =
  | (typeof LIVE_STEP)[keyof typeof LIVE_STEP]
  | `purpose:${string}`
  | `control:${PrimaryRunControl["kind"]}`;

export interface LiveReadout {
  readonly step: LiveStep;
  readonly text: string;
  readonly callId: string | null;
  readonly work: RunWork;
  readonly waiting: boolean;
  readonly title: string | null;
}

export const PRIMARY_RUN_CONTROL_KIND = {
  approval: "approval",
  connection: "connection",
  waiting: "waiting",
  server: "server",
  none: "none",
  compacting: "compacting",
  stopping: "stopping"
} as const;

export type PrimaryRunControl =
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.none }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.server; readonly text: string }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.stopping }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.approval }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.connection; readonly label: string }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.compacting }
  | { readonly kind: typeof PRIMARY_RUN_CONTROL_KIND.waiting };

export interface ForegroundRunControlInput {
  readonly approvalPending: boolean;
  readonly compacting: boolean;
  readonly connectionLabel: string | null;
  readonly serverStatus: string | null;
  readonly stopping: boolean;
}

export const NO_CONTROL_SIGNALS: ForegroundRunControlInput = {
  approvalPending: false,
  compacting: false,
  connectionLabel: null,
  serverStatus: null,
  stopping: false
};

export function foregroundRunControl(input: ForegroundRunControlInput): PrimaryRunControl {
  if (input.serverStatus) return { kind: "server", text: input.serverStatus };
  if (input.stopping) return { kind: "stopping" };
  if (input.approvalPending) return { kind: "approval" };
  if (input.connectionLabel) return { kind: "connection", label: input.connectionLabel };
  if (input.compacting) return { kind: "compacting" };
  return { kind: "none" };
}

export const compactingControl = (compacting: boolean): PrimaryRunControl =>
  foregroundRunControl({ ...NO_CONTROL_SIGNALS, compacting });

export interface LiveFacts {
  readonly control: PrimaryRunControl;
  readonly work: RunWork;
  readonly reading: boolean;
  readonly call: ActivityItem | null;
  readonly thinking: boolean;
  readonly answering: boolean;
}

export function primaryRunActivity(
  input: LiveFacts & { readonly purpose: string | null; readonly remainingWork: boolean }
): { readonly readout: LiveReadout; readonly immediate: boolean; readonly visible: boolean } {
  const control = controlPresentation(input.control);
  const [step, text]: readonly [LiveStep, string] =
    control !== undefined ? [`control:${input.control.kind}`, control.text] : stepWords(input);
  return {
    readout: {
      step,
      text,
      callId:
        input.call && activityItemStatus(input.call) === ACTIVITY_ITEM_STATUS.ongoing
          ? input.call.id
          : null,
      work: input.control.kind === PRIMARY_RUN_CONTROL_KIND.compacting ? "compacting" : input.work,
      waiting: control?.waiting ?? false,
      title: control === undefined && !input.reading ? (input.purpose ?? null) : null
    },
    immediate: control?.immediate ?? false,
    visible:
      control !== undefined ||
      input.reading ||
      input.thinking === true ||
      input.remainingWork === true ||
      input.answering !== true
  };
}

function stepWords(input: {
  readonly purpose: string | null;
  readonly reading: boolean;
  readonly thinking: boolean;
}): readonly [LiveStep, string] {
  if (input.reading) return [LIVE_STEP.reading, "Reading your message"];
  if (input.thinking === true) return [LIVE_STEP.thinking, "Thinking"];
  if (input.purpose !== null) return [`purpose:${input.purpose}`, input.purpose];
  return [LIVE_STEP.working, "Working"];
}

function controlPresentation(
  control: PrimaryRunControl
): { readonly text: string; readonly waiting: boolean; readonly immediate: boolean } | undefined {
  switch (control.kind) {
    case PRIMARY_RUN_CONTROL_KIND.none:
      return undefined;
    case PRIMARY_RUN_CONTROL_KIND.server:
      return { text: control.text, waiting: false, immediate: true };
    case PRIMARY_RUN_CONTROL_KIND.stopping:
      return { text: "Stopping", waiting: false, immediate: true };
    case PRIMARY_RUN_CONTROL_KIND.approval:
      return { text: "Awaiting approval", waiting: true, immediate: true };
    case PRIMARY_RUN_CONTROL_KIND.connection:
      return { text: `Connect ${control.label}`, waiting: true, immediate: true };
    case PRIMARY_RUN_CONTROL_KIND.compacting:
      return { text: "Working", waiting: false, immediate: true };
    case PRIMARY_RUN_CONTROL_KIND.waiting:
      return { text: "Waiting", waiting: true, immediate: true };
  }
}
