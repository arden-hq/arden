import {
  INBOX_FAILURE_ORIGIN,
  INBOX_TASK_ASK,
  INBOX_TASK_NUMBERING
} from "@/lib/protocolValues/states";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { upperFirst } from "@arden-hq/std/text";
import { previewMarkup } from "@arden-hq/protocol/chat";
import { APPROVAL_PREVIEW, type RuntimeConnectionSnapshot } from "@arden-hq/protocol/chat";
import { INBOX_SPACE } from "@arden-hq/protocol/inbox";
import { nameText, spaceIdOf, type SessionListItem } from "@arden-hq/protocol/sessions";
import {
  runApprovalConnection,
  runApprovalPresentation,
  runApprovalText
} from "@/domain/approval/approvalFields";
import type {
  InboxApprovalItem,
  InboxBlockedTaskItem,
  InboxFailureGroupItem,
  InboxGroup,
  InboxItem,
  InboxPlanLimitItem,
  InboxView
} from "@/api/inbox";
import { ticketLabel } from "@/lib/format/ticket";
import { toolTitle } from "@/domain/activity/toolTitle";
import { resetPhrase, windowName } from "@/lib/planLimits";
import { quoted } from "@arden-hq/std/count";
import { INBOX_ITEM_SOURCE, INBOX_PLAN_LIMIT_ITEM_LEVEL } from "@/lib/protocolValues/inbox";
import { RUN_APPROVAL_KIND } from "@/lib/protocolValues/runs";

function isNeededFromYou(item: InboxItem): boolean {
  return item.counted;
}

export function groupsFor(view: InboxView): InboxGroup[] {
  return view.groups
    .map((group) => ({
      ...group,
      items: group.items.filter(isNeededFromYou)
    }))
    .filter((group) => group.items.length > 0);
}

function isFailure(item: InboxItem): boolean {
  return item.source === INBOX_ITEM_SOURCE.failure;
}

export function failuresOf(view: InboxView): InboxView {
  return keepOnly(view, isFailure);
}

function keepOnly(view: InboxView, keep: (item: InboxItem) => boolean): InboxView {
  const groups = view.groups
    .map((group) => {
      const items = group.items.filter(keep);
      return { ...group, items, count: items.filter(isNeededFromYou).length };
    })
    .filter((group) => group.items.length > 0);
  const removed = view.groups.reduce(
    (total, group) => total + group.items.filter((item) => !keep(item)).length,
    0
  );
  return {
    ...view,
    groups,
    count: groups.reduce((total, group) => total + group.count, 0),
    unread_count: groups.reduce(
      (total, group) => total + group.items.filter((item) => item.counted && item.unread).length,
      0
    ),
    total_items: Math.max(0, view.total_items - removed)
  };
}

export function approvalsOf(view: InboxView): InboxApprovalItem[] {
  return view.groups
    .flatMap((group) => group.items)
    .filter((item): item is InboxApprovalItem => item.source === INBOX_ITEM_SOURCE.approval)
    .sort((left, right) => right.at.localeCompare(left.at));
}

export type InboxRowKind = "question" | "approval" | "blocked" | "failure" | "incident" | "limit";

export function rowKind(item: InboxItem): InboxRowKind {
  switch (item.source) {
    case INBOX_ITEM_SOURCE.question:
      return "question";
    case INBOX_ITEM_SOURCE.approval:
      return "approval";
    case INBOX_ITEM_SOURCE.blockedTask:
      return "blocked";
    case INBOX_ITEM_SOURCE.failure:
      return "failure";
    case INBOX_ITEM_SOURCE.incident:
      return "incident";
    case INBOX_ITEM_SOURCE.planLimit:
      return "limit";
  }
}

export interface InboxLookup {
  spaceForSession: (sessionId: string) => string | null;
  chatName: (sessionId: string) => string | null;
  automationName: (taskId: string) => string | null;
}

export function inboxLookupOf(state: {
  readonly sessions: ReadonlyArray<Pick<SessionListItem, "session_id" | "space" | "name">>;
  readonly spaces: ReadonlyArray<{ key: string; title: string }>;
  readonly automations: ReadonlyArray<{ task_id: string; name: string }>;
}): InboxLookup {
  const spaceTitles = new Map(state.spaces.map((space) => [space.key, space.title]));
  const sessionSpace = new Map(state.sessions.map((row) => [row.session_id, spaceIdOf(row.space)]));
  const sessionNames = new Map(state.sessions.map((row) => [row.session_id, nameText(row.name)]));
  const automationNames = new Map(state.automations.map((row) => [row.task_id, row.name]));
  return {
    spaceForSession: (sessionId) => {
      const spaceId = sessionSpace.get(sessionId);
      return (spaceId && spaceTitles.get(spaceId)) || null;
    },
    chatName: (sessionId) => sessionNames.get(sessionId) || null,
    automationName: (taskId) => automationNames.get(taskId) ?? null
  };
}

const EMPTY_LOOKUP: InboxLookup = {
  spaceForSession: () => null,
  chatName: () => null,
  automationName: () => null
};

function oneLine(value: string): string {
  return previewMarkup(value) ?? "";
}

export interface InboxMetaPart {
  text: string;
  mono: boolean;
}

const CONNECTION_VERB: Record<RuntimeConnectionSnapshot["reason"], string> = {
  not_configured: "Connect",
  disabled: "Enable",
  auth_required: "Reconnect",
  scope_required: "Reconnect",
  degraded: "Reconnect"
};

function approvalFallbackTitle(item: InboxApprovalItem): string {
  const subject = oneLine(runApprovalText(item.subject) ?? "");
  if (!subject) return `${DECISION_WORD.allow} ${quoted(toolTitle(item.tool_name))}?`;
  const connection = runApprovalConnection(item);
  if (item.kind === RUN_APPROVAL_KIND.integrationConnection && connection !== null) {
    return `${CONNECTION_VERB[connection.reason]} ${subject}`;
  }
  return subject;
}

function blockedTitle(item: InboxBlockedTaskItem): string {
  return oneLine(item.ask.kind === INBOX_TASK_ASK.asked ? item.ask.text : "") || oneLine(item.text);
}

const LEGACY_BLOCKER_PREFIXES = ["capability: ", "dependency: ", "needs_input: ", "transient: "];

function failureTitle(cause: string): string {
  if (cause.startsWith("OpenAI request failed with status ")) return "Model request failed";
  if (cause.startsWith("structured output failed validation"))
    return "Worker returned an invalid result";
  const title = oneLine(cause);
  const prefix = LEGACY_BLOCKER_PREFIXES.find((candidate) => title.startsWith(candidate));
  return upperFirst(prefix === undefined ? title : title.slice(prefix.length));
}

function firstLine(value: string): string {
  for (const line of value.split("\n")) {
    const text = oneLine(line);
    if (text) return text;
  }
  return "";
}

const CHANGED_FIELD = /^([A-Za-z][A-Za-z0-9 _-]{0,30}):\s*(\S.*)$/;

const SPOKEN_VALUE: Record<string, string> = { true: "on", false: "off", none: "nothing" };

const RUNNING_FIELD = new Set(["status", "enabled", "active"]);

const RUNNING_VERB: Record<string, string> = { on: "resume it", off: "pause it" };

function changeLine(preview: string): string {
  const line = firstLine(preview);
  const field = CHANGED_FIELD.exec(line);
  if (!field) return line;
  const [, rawLabel = "", rawValue = ""] = field;
  const label = rawLabel.trim();
  const value = SPOKEN_VALUE[rawValue.trim().toLowerCase()] ?? rawValue.trim();
  if (RUNNING_FIELD.has(label.toLowerCase())) return RUNNING_VERB[value] ?? `${label}: ${value}`;
  return `${label}: ${value}`;
}

function withReason(sentence: string, detail: string | null): string {
  const why = oneLine(detail ?? "");
  if (!why || sentence.includes(why)) return sentence;
  return `${sentence} — ${why}`;
}

function presentedLine(item: InboxApprovalItem): string {
  const fields = runApprovalPresentation(item)?.fields ?? [];
  if (fields.length === 0) return "";
  const shown = fields
    .filter((field) => field.value.trim().length > 0)
    .slice(0, 2)
    .map((field) => `${field.label}: ${field.value}`)
    .join(", ");
  return oneLine(shown);
}

function approvalTitle(item: InboxApprovalItem): string {
  const headline = oneLine(runApprovalPresentation(item)?.title ?? "");
  const detail = runApprovalText(item.detail) ?? null;
  const description = oneLine(runApprovalText(item.description) ?? "");
  if (headline) return withReason(description || headline, detail);
  const said = description;
  const argued =
    changeLine(item.preview.kind === APPROVAL_PREVIEW.preview ? item.preview.text : "") ||
    presentedLine(item);
  if (!said) return argued || withReason(approvalFallbackTitle(item), detail);
  if (!argued || said.includes(argued)) return withReason(said, detail);
  return `${said} — ${argued}`;
}

function planLimitTitle(item: InboxPlanLimitItem): string {
  const resets = resetPhrase(item.resets_at, Date.parse(item.at));
  const reached = item.reached;
  switch (reached.level) {
    case INBOX_PLAN_LIMIT_ITEM_LEVEL.background:
      return `Background work paused at ${reached.limit_percent}%, resumes ${resets}`;
    case INBOX_PLAN_LIMIT_ITEM_LEVEL.arden:
      return `Paused at ${reached.limit_percent}%, resumes ${resets}`;
    case INBOX_PLAN_LIMIT_ITEM_LEVEL.usedUp:
      return `Codex limit used up, resumes ${resets}`;
  }
}

export function rowTitle(item: InboxItem): string {
  switch (item.source) {
    case INBOX_ITEM_SOURCE.question:
      return oneLine(item.question.content.prompt);
    case INBOX_ITEM_SOURCE.blockedTask:
      return blockedTitle(item);
    case INBOX_ITEM_SOURCE.approval:
      return approvalTitle(item);
    case INBOX_ITEM_SOURCE.failure:
      return failureTitle(item.cause);
    case INBOX_ITEM_SOURCE.incident:
      return oneLine(item.summary);
    case INBOX_ITEM_SOURCE.planLimit:
      return planLimitTitle(item);
  }
}

function failureWhere(item: InboxFailureGroupItem, lookup: InboxLookup): string {
  if (item.space.kind === INBOX_SPACE.space) return item.space.title;
  if (item.origin.kind === INBOX_FAILURE_ORIGIN.automation)
    return lookup.automationName(item.origin.automation_task_id) ?? "An automation";
  return item.origin.kind === INBOX_FAILURE_ORIGIN.workflow ? "Workflow" : "Worker";
}

function approvalWhere(item: InboxApprovalItem, lookup: InboxLookup): string | null {
  const where = item.destination_session_id;
  return lookup.spaceForSession(where) ?? lookup.chatName(where);
}

function runCountLabel(count: number): string {
  return `${count} ${count === 1 ? "run" : "runs"} affected`;
}

export function rowMeta(item: InboxItem, lookup: InboxLookup = EMPTY_LOOKUP): InboxMetaPart[] {
  switch (item.source) {
    case INBOX_ITEM_SOURCE.question: {
      const sessionId = item.question.destination_session_id;
      return [
        {
          text: lookup.chatName(sessionId) ?? lookup.spaceForSession(sessionId) ?? "Chat",
          mono: false
        }
      ];
    }
    case INBOX_ITEM_SOURCE.blockedTask:
      return [
        {
          text: ticketLabel(
            item.space.kind === INBOX_SPACE.space ? item.space.title : null,
            item.numbering.kind === INBOX_TASK_NUMBERING.numbered ? item.numbering.seq : null
          ),
          mono: true
        }
      ];
    case INBOX_ITEM_SOURCE.approval: {
      const where = approvalWhere(item, lookup);
      const presentation = runApprovalPresentation(item);
      const argument = oneLine(presentation?.fields[0]?.value ?? "");
      const mono = argument.length > 0 && !/\s/.test(argument);
      return [
        ...(where ? [{ text: where, mono: false }] : []),
        ...(argument && presentation?.title ? [{ text: argument, mono }] : [])
      ];
    }
    case INBOX_ITEM_SOURCE.failure:
      return [
        { text: failureWhere(item, lookup), mono: false },
        ...(item.run_count > 1 ? [{ text: runCountLabel(item.run_count), mono: false }] : [])
      ];
    case INBOX_ITEM_SOURCE.incident:
      return [
        { text: "Delivery", mono: false },
        { text: item.delivery_id, mono: true }
      ];
    case INBOX_ITEM_SOURCE.planLimit:
      return [
        { text: `Codex ${windowName(item)}`, mono: false },
        { text: `${Math.round(item.used_percent)}% used`, mono: false }
      ];
  }
}
