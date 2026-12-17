import type { ActivityItem } from "@/stores";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";
import type { RunWork } from "@/components/ui/RunDotLoader";
import { activityItemStatus } from "@/domain/activity/agent";

type LiveStep =
  | "reading"
  | "thinking"
  | "working"
  | "composing"
  | "settling"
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

export type LiveAnswerPhase = "none" | "streaming" | "settled";

export interface LiveFacts {
  readonly control: PrimaryRunControl;
  readonly work: RunWork;
  readonly reading: boolean;
  readonly call: ActivityItem | null;
  readonly thinking: boolean;
  readonly answer: LiveAnswerPhase;
}

export function liveStepKind(step: LiveReadout["step"]): string {
  if (step.startsWith("control:")) return "control";
  if (step.startsWith("purpose:")) return "purpose";
  return step;
}

export function isImmediateLiveStep(step: LiveReadout["step"]): boolean {
  return step.startsWith("control:") || step === "reading" || step === "reconnecting";
}

export function primaryRunActivity(
  input: LiveFacts & {
    readonly purpose: string | null;
    readonly remainingWork: boolean;
    readonly runId: string | null;
  }
): { readonly readout: LiveReadout; readonly immediate: boolean; readonly visible: boolean } {
  const control = controlPresentation(input.control);
  const ongoingCall =
    input.call !== null && activityItemStatus(input.call) === ACTIVITY_ITEM_STATUS.ongoing;
  if (
    control === undefined &&
    !input.reading &&
    !input.thinking &&
    !ongoingCall &&
    !input.remainingWork &&
    input.answer !== "none"
  ) {
    const open = input.answer === "streaming";
    return {
      readout: {
        step: open ? "composing" : "settling",
        text: "",
        callId: null,
        work: "model",
        waiting: false,
        title: null
      },
      immediate: true,
      visible: open
    };
  }
  const [step, text]: readonly [LiveStep, string] =
    control !== undefined ? [`control:${input.control.kind}`, control.text] : stepWords(input);
  return {
    readout: {
      step,
      text,
      callId: ongoingCall && input.call !== null ? input.call.id : null,
      work: input.control.kind === "compacting" ? "compacting" : input.work,
      waiting: control?.waiting ?? false,
      title: control === undefined && !input.reading ? (input.purpose ?? null) : null
    },
    immediate: control?.immediate ?? input.reading,
    visible: true
  };
}

export function sameLiveReadout(a: LiveReadout, b: LiveReadout): boolean {
  return (
    a.step === b.step &&
    a.text === b.text &&
    a.callId === b.callId &&
    a.work === b.work &&
    a.waiting === b.waiting &&
    a.title === b.title
  );
}

export type StripPresence = "shown" | "beat" | "dots";

export function stripPresence(input: {
  readonly step: LiveReadout["step"];
  readonly landed: string;
  readonly quietAfter: string | null;
}): StripPresence {
  if (input.step !== "composing") return "shown";
  return input.quietAfter === input.landed ? "dots" : "beat";
}

const QUIET_WORKING_MS = 5_000;
const QUIET_THINKING_MS = 2_500;

export function quietStartDelayMs(step: LiveReadout["step"]): number | null {
  if (step === "working") return QUIET_WORKING_MS;
  if (step === "thinking") return QUIET_THINKING_MS;
  return null;
}

const READING_MESSAGE_PHRASES = [
  "Reading your message",
  "Taking a look",
  "Having a look",
  "Catching up",
  "On it",
  "Reading it over"
] as const;

function readingMessagePhrase(runId: string | null): string {
  if (!runId) return READING_MESSAGE_PHRASES[0];
  let hash = 2166136261;
  for (let index = 0; index < runId.length; index += 1) {
    hash = Math.imul(hash ^ runId.charCodeAt(index), 16777619);
  }
  return (
    READING_MESSAGE_PHRASES[(hash >>> 0) % READING_MESSAGE_PHRASES.length] ??
    READING_MESSAGE_PHRASES[0]
  );
}

function stepWords(input: {
  readonly purpose: string | null;
  readonly reading: boolean;
  readonly runId: string | null;
  readonly thinking: boolean;
}): readonly [LiveStep, string] {
  if (input.reading) return ["reading", readingMessagePhrase(input.runId)];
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
