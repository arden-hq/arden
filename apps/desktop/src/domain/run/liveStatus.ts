import type { ActivityItem } from "@/stores";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";
import type { RunWork } from "@/components/ui/RunDotLoader";
import { activityItemStatus } from "@/domain/activity/agent";

type LiveStep =
  | "reading"
  | "thinking"
  | "working"
  | "reconnecting"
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

export type PrimaryRunControl =
  | { readonly kind: "none" }
  | { readonly kind: "server"; readonly text: string }
  | { readonly kind: "stopping" }
  | { readonly kind: "approval" }
  | { readonly kind: "connection"; readonly label: string }
  | { readonly kind: "compacting" }
  | { readonly kind: "waiting" };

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
      work: input.control.kind === "compacting" ? "compacting" : input.work,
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

export const QUIET_WORKING_MS = 5_000;
export const QUIET_THINKING_MS = 2_500;

export function quietStartDelayMs(step: LiveReadout["step"]): number | null {
  if (step === "working") return QUIET_WORKING_MS;
  if (step === "thinking") return QUIET_THINKING_MS;
  return null;
}

function stepWords(input: {
  readonly purpose: string | null;
  readonly reading: boolean;
  readonly thinking: boolean;
}): readonly [LiveStep, string] {
  if (input.reading) return ["reading", "Reading your message"];
  if (input.purpose !== null) return [`purpose:${input.purpose}`, input.purpose];
  if (input.thinking === true) return ["thinking", "Thinking"];
  return ["working", "Working"];
}

function controlPresentation(
  control: PrimaryRunControl
): { readonly text: string; readonly waiting: boolean; readonly immediate: boolean } | undefined {
  switch (control.kind) {
    case "none":
      return undefined;
    case "server":
      return { text: control.text, waiting: false, immediate: true };
    case "stopping":
      return { text: "Stopping", waiting: false, immediate: true };
    case "approval":
      return { text: "Awaiting approval", waiting: true, immediate: true };
    case "connection":
      return { text: `Connect ${control.label}`, waiting: true, immediate: true };
    case "compacting":
      return { text: "Working", waiting: false, immediate: true };
    case "waiting":
      return { text: "Waiting", waiting: true, immediate: true };
  }
}
