import { COMPUTER_WINDOW } from "@arden-hq/protocol/computer";
import { countOf } from "@arden-hq/std/count";
import { clipLine } from "@arden-hq/std/text";
import type { ActivityItem } from "@/stores";
import { activityItemStatus, isCodeMode } from "@/domain/activity/agent";
import { codeModeCallSummary, codeModeSubcallSummary } from "@/stores/code-mode";
import { useStore } from "@/stores";
import { sessionByRef } from "@/stores/session-sets";
import { chatName } from "@/domain/chat/sessionPresentation";
import {
  callKindWords,
  callSubject,
  waitingVerb,
  type CallSubject,
  type CallWordsInput,
  type StepIconKey
} from "@/domain/activity/callWords";
import { SAVED_DRAFT_WORDS, parseCallArgs } from "@arden-hq/protocol/views";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_ROW } from "@arden-hq/protocol/tools";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";

export interface OperationLabel {
  verb: string;
  subject: CallSubject | null;
  iconKey: StepIconKey;
  noun: string | null;
}

const MAX_DETAIL = 64;

function truncate(s: string): string {
  return clipLine(s, MAX_DETAIL);
}

const parsedArgs = new WeakMap<
  ActivityItem,
  { readonly args: string | null; readonly parsed: Record<string, unknown> | null }
>();

function itemArgs(item: ActivityItem): Record<string, unknown> | null {
  const held = parsedArgs.get(item);
  if (held !== undefined && held.args === item.args) return held.parsed;
  const parsed = parseCallArgs(item.args ?? undefined);
  parsedArgs.set(item, { args: item.args, parsed });
  return parsed;
}

function callWords(item: ActivityItem): CallWordsInput {
  if (item.mailDraft !== null) {
    return { name: SAVED_DRAFT_WORDS, displayName: null, args: null, icon: null, noun: null };
  }
  return {
    name: item.kind,
    displayName: item.displayName ?? null,
    args: itemArgs(item),
    icon: item.icon,
    noun: item.noun
  };
}

function callTitle(item: ActivityItem): string | null {
  const t = item.displayTitle;
  if (typeof t !== "string" || !t.trim()) return null;
  return activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing ? truncate(t) : null;
}

function operationKindLabel(item: ActivityItem): {
  verb: string;
  iconKey: StepIconKey;
  noun: string | null;
} {
  return callKindWords(callWords(item));
}

export function operationLabel(item: ActivityItem): OperationLabel {
  const base = operationKindLabel(item);
  const title = callTitle(item);
  const script = isCodeMode(item);
  const ongoing = activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing;
  const trace = script ? item.codeModeTrace : null;
  let callNames: ReadonlyArray<string> | undefined;
  if (item.codeModeCalls && item.codeModeCalls.length > 0) {
    callNames = item.codeModeCalls;
  } else if (trace && trace.tools.length > 0) {
    callNames = trace.tools.map((tool) => tool.name);
  }
  const summary = script ? codeModeCallSummary(callNames, ongoing ? "running" : "done") : undefined;
  const subcallText = script
    ? codeModeSubcallSummary(trace?.subcalls, ongoing ? "running" : "done")
    : undefined;
  const deliverableCount = script ? (trace?.deliverables?.length ?? 0) : 0;
  const deliverableText =
    deliverableCount > 0 ? `Saved ${countOf(deliverableCount, "output")}` : undefined;
  const phase = script && ongoing ? trace?.phases.at(-1) : undefined;
  const agents = script ? (trace?.agents.length ?? 0) : 0;
  let moved: string | undefined;
  if (script && trace?.detached != null)
    moved = agents > 0 ? `with ${countOf(agents, "agent")}` : "moved to the background";
  if (item.computerStep !== null) {
    return {
      verb: title ?? item.computerStep.title,
      subject:
        item.computerStep.window.kind === COMPUTER_WINDOW.titled
          ? { kind: "text", value: item.computerStep.window.title }
          : null,
      iconKey: base.iconKey,
      noun: base.noun
    };
  }
  if (item.mailDraft !== null) {
    return {
      verb: title ?? `Saved as a draft in ${item.mailDraft.account}`,
      subject: null,
      iconKey: base.iconKey,
      noun: base.noun
    };
  }
  const waitingTool =
    script && ongoing && trace?.tools.some((tool) => tool.status === "waiting") === true;
  const activeTools =
    script && ongoing && trace?.tools.some((tool) => tool.status === "running") === true;
  const activeSubcalls = script && ongoing && (trace?.subcalls?.active ?? 0) > 0;
  const words = (value: string): CallSubject => ({ kind: "text", value });
  let subject: CallSubject | null = null;
  if (waitingTool) subject = words("Waiting for approval");
  else if (activeSubcalls && !activeTools && subcallText) subject = words(truncate(subcallText));
  else if (summary) subject = words(truncate(summary));
  else if (subcallText) subject = words(truncate(subcallText));
  else if (deliverableText) subject = words(truncate(deliverableText));
  else if (title !== null && phase !== undefined && phase.trim() !== title.trim())
    subject = words(truncate(phase));
  else if (moved !== undefined) subject = words(moved);
  else if (toolDisplay(item.kind.toLowerCase()).row === TOOL_DISPLAY_ROW.chatRead)
    subject = chatSubject(item);
  else if (!script) subject = callSubject(callWords(item), MAX_DETAIL);
  const verb = title ?? (phase !== undefined ? truncate(phase) : base.verb);
  return { verb, subject, iconKey: base.iconKey, noun: base.noun };
}

export function liveStepMeta(item: ActivityItem): string | undefined {
  if (!isCodeMode(item) || activityItemStatus(item) !== ACTIVITY_ITEM_STATUS.ongoing) {
    return undefined;
  }
  const title = item.displayTitle?.trim();
  const { subject } = operationLabel(item);
  if (title !== undefined && title !== "") return subject?.value;
  return item.codeModeTrace?.tools.some((tool) => tool.status === "waiting")
    ? "Waiting for approval"
    : undefined;
}

function chatSubject(item: ActivityItem): CallSubject | null {
  const ref = itemArgs(item)?.session_ref;
  if (typeof ref !== "string") return null;
  const session = sessionByRef(useStore.getState().sessions, ref);
  return session === undefined ? null : { kind: "text", value: truncate(chatName(session)) };
}

export function waitingCallVerb(item: ActivityItem): string {
  return waitingVerb(operationKindLabel(item).verb);
}
