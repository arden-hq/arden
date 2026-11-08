import type { ActivityItem } from "@/stores";
import type { RunWork } from "@/components/ui/RunDotLoader";
import { activityItemStatus } from "@/domain/activity/agent";

export interface LiveReadout {
  readonly step: string;
  readonly text: string;
  readonly callId?: string | undefined;
  readonly target?: string | undefined;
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
  readonly approvalPending?: boolean;
  readonly compacting?: boolean;
  readonly connectionLabel?: string | null;
  readonly serverStatus?: string | null;
  readonly stopping?: boolean;
}

export function foregroundRunControl(input: ForegroundRunControlInput): PrimaryRunControl {
  if (input.serverStatus) return { kind: "server", text: input.serverStatus };
  if (input.stopping) return { kind: "stopping" };
  if (input.approvalPending) return { kind: "approval" };
  if (input.connectionLabel) return { kind: "connection", label: input.connectionLabel };
  if (input.compacting) return { kind: "compacting" };
  return { kind: "none" };
}

export function primaryRunActivity(input: {
  readonly control: PrimaryRunControl;
  readonly purpose: string | undefined;
  readonly work: RunWork;
  readonly reading: boolean;
  readonly call?: ActivityItem | null;
  readonly thinking?: boolean;
  readonly answering?: boolean;
  readonly remainingWork?: boolean;
}): { readonly readout: LiveReadout; readonly immediate: boolean; readonly visible: boolean } {
  const control = controlPresentation(input.control);
  const [step, text] =
    control !== undefined ? [`control:${input.control.kind}`, control.text] : stepWords(input);
  return {
    readout: {
      step,
      text,
      callId:
        input.call && activityItemStatus(input.call) === "ongoing" ? input.call.id : undefined,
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

function stepWords(input: {
  readonly purpose: string | undefined;
  readonly reading: boolean;
  readonly thinking?: boolean;
}): readonly [string, string] {
  if (input.reading) return ["reading", "Reading your message"];
  if (input.thinking === true) return ["thinking", "Thinking"];
  if (input.purpose !== undefined) return [`purpose:${input.purpose}`, input.purpose];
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
