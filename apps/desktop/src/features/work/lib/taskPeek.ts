import { appDestinationHref } from "@/lib/navigation/appDestination";
import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat";
import {
  QUESTION_RESOLUTION,
  RUN_QUESTION_ANSWER,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { signalSourceLabel } from "@arden-hq/protocol/signals";
import { TOKEN_CAP, type TokenCap } from "@arden-hq/protocol/settings";
import {
  HOME_CHAT,
  RUN_REF,
  RUN_RESULT,
  SOURCE_ITEM,
  SOURCE_KIND,
  SOURCE_LINK,
  SOURCE_SENDER,
  TASK_ACTIVITY,
  TASK_BODY,
  TASK_CREATOR,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  TASK_SPACE,
  TASK_STATE,
  TASK_STOP,
  type SpaceTask,
  type SpaceTaskEvidence,
  type SpaceTaskState,
  type SpaceTaskStopKind,
  type SpaceWorkPage,
  type TaskBody
} from "@arden-hq/protocol/spaces/work";
import { compactCount } from "@arden-hq/std/count";
import { dayWordsInSentence, formatDayClock } from "@arden-hq/std/time";
import { TASK_TOKEN_CAP_CHOICES } from "@/domain/run/tokenCaps";
import { operationLabel } from "@/domain/activity/operationLabel";
import { taskHistoryText } from "@/domain/task/taskHistory";
import { stepState } from "@/domain/work/workPeek";
import { STATE_LABEL, WAIT_TITLE, waitOf, type WorkState } from "@/domain/work/workState";
import { formatRelativePast, formatRelativePastAgo } from "@/lib/format/format";
import { markdownTaskItems } from "@/lib/markdown/markdownTasks";
import type { MenuEntry } from "@/lib/menu/model";
import type { ActivityItem } from "@/stores/activity-types";
import { sessionById } from "@/stores/session-sets";
import type { TaskStopState } from "@/stores/tasks";

export function taskStepLabel(item: ActivityItem): string {
  const state = stepState(item);
  const title = item.displayTitle?.trim();
  if ((state === "running" || state === "waiting") && title !== undefined && title !== "")
    return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}

export const TICKET_REST = 416;
export const TICKET_MAX = 640;

export type TaskRun = SpaceWorkPage["runs"][number];

export interface TaskNote {
  readonly description: string | null;
  readonly stepsHeading: string | null;
  readonly steps: ReadonlyArray<{
    readonly index: number;
    readonly text: string;
    readonly done: boolean;
  }>;
  readonly more: string | null;
}

const NOTE_HEADING = /^\s*(?:#{1,6}\s+(.+?)\s*#*|\*\*(.+?)\*\*|__(.+?)__)\s*:?\s*$/;

export const taskBodyText = (body: TaskBody): string | null =>
  body.kind === TASK_BODY.detailed ? body.text : null;

export function parseTaskNote(taskBody: TaskBody): TaskNote {
  const body = taskBodyText(taskBody);
  if (!body?.trim()) return { description: null, stepsHeading: null, steps: [], more: null };
  const lines = body.split("\n");
  const tasks = new Map(markdownTaskItems(body).map((task) => [task.line, task]));
  const steps: { index: number; text: string; done: boolean }[] = [];
  const description: string[] = [];
  const more: string[] = [];
  let past = false;
  for (const [index, line] of lines.entries()) {
    const step = tasks.get(index + 1);
    if (step) {
      steps.push(step);
      past = true;
      continue;
    }
    if (past) more.push(line);
    else description.push(line);
  }
  let stepsHeading: string | null = null;
  if (steps.length > 0) {
    while (description.at(-1)?.trim() === "") description.pop();
    const heading = description.at(-1)?.match(NOTE_HEADING);
    if (heading) {
      stepsHeading = (heading[1] ?? heading[2] ?? heading[3] ?? "").trim() || null;
      description.pop();
    }
  }
  const text = (parts: string[]) => {
    const joined = parts.join("\n").replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
    return joined.trim() ? joined : null;
  };
  return { description: text(description), stepsHeading, steps, more: text(more) };
}

export function unrepeatedRunWords(
  runWords: string | null | undefined,
  stopReason: string | null | undefined,
  cardText: string | undefined
): string | null {
  if (!runWords || (stopReason && runWords === RESTART_INTERRUPTION)) return null;
  const trimmed = runWords.trim();
  if (trimmed === "" || trimmed === stopReason?.trim() || trimmed === cardText?.trim()) return null;
  return runWords;
}

export function taskHomeName(
  item: Pick<SpaceTask, "space" | "home_chat">,
  spaces: readonly { readonly key: string; readonly title: string }[] | undefined,
  sessions: readonly { readonly session_id: string; readonly name: SessionName }[]
): string | null {
  if (item.space.kind === TASK_SPACE.space) {
    const spaceId = item.space.space_id;
    return spaces?.find((space) => space.key === spaceId)?.title ?? "Space";
  }
  if (item.home_chat.kind === HOME_CHAT.none) return null;
  const home = sessionById(sessions, item.home_chat.session_id);
  return (home && nameText(home.name)) || "Chat";
}

export type TaskOrigin =
  | { readonly kind: "chat"; readonly label: string }
  | { readonly kind: "connection_item"; readonly label: string; readonly url?: string | undefined };

export function taskOrigin(
  item: Pick<SpaceTask, "sources">,
  sessions: readonly { readonly session_id: string; readonly name: SessionName }[]
): TaskOrigin | undefined {
  const items = item.sources.filter((source) => source.kind === SOURCE_KIND.connection_item);
  if (items.length > 0) {
    const recorded = items.find((source) => source.item.kind === SOURCE_ITEM.recorded);
    const extra = items.length - 1;
    const more = extra > 0 ? ` and ${extra} more` : "";
    if (recorded !== undefined && recorded.item.kind === SOURCE_ITEM.recorded) {
      const service = signalSourceLabel(recorded.item.source);
      const title = recorded.item.title.trim();
      const sender =
        recorded.item.sender.kind === SOURCE_SENDER.named
          ? recorded.item.sender.name.trim() || undefined
          : undefined;
      let base = service;
      if (title !== "") base = `${service}: ${title}`;
      else if (sender !== undefined) base = `${service} from ${sender}`;
      const url =
        recorded.item.link.kind === SOURCE_LINK.linked ? recorded.item.link.url : undefined;
      return { kind: "connection_item", label: `${base}${more}`, url };
    }
    return {
      kind: "connection_item",
      label: items.length > 1 ? `${items.length} connected items` : "a connected item",
      url: undefined
    };
  }
  const chat = item.sources.find((source) => source.kind === SOURCE_KIND.chat);
  if (chat === undefined) return undefined;
  const session = sessionById(sessions, chat.session_id);
  const label = (session && nameText(session.name)) || undefined;
  return label === undefined ? undefined : { kind: "chat", label };
}

const RUN_EVENTS = new Set([
  "blocked",
  "completed",
  "done",
  "failed",
  "progress",
  "result",
  "stopped"
]);

export const taskRunning = (run: TaskRun | undefined): boolean =>
  run?.run.kind === TASK_RUN.running;

export function taskRunChatId(run: TaskRun): string | null {
  if (run.run.kind === TASK_RUN.none) return null;
  return run.run.chat_run.kind === RUN_REF.run ? run.run.chat_run.run_id : null;
}

export const taskRunResultText = (run: TaskRun | undefined): string | null =>
  run?.run.kind === TASK_RUN.ended && run.run.result.kind === RUN_RESULT.result
    ? run.run.result.text
    : null;

export const stopReasonOf = (item: SpaceTask): string | null =>
  item.activity.kind === TASK_ACTIVITY.stopped && item.activity.stop.kind === TASK_STOP.recorded
    ? item.activity.stop.reason
    : null;

export const stopKindOf = (item: SpaceTask): SpaceTaskStopKind | null =>
  item.activity.kind === TASK_ACTIVITY.stopped && item.activity.stop.kind === TASK_STOP.recorded
    ? item.activity.stop.stop_kind
    : null;

export function stopLabel(inFlight: boolean, stop: TaskStopState | undefined): string {
  if (inFlight) return "Stopping…";
  if (stop?.phase === "acknowledged") return "Winding down";
  return stop !== undefined ? "Retry Stop" : "Stop";
}

export function isTokenBudgetStop(item: SpaceTask, stopReason: string | null): boolean {
  if (item.token_budget.kind !== TOKEN_CAP.capped) return false;
  return stopReason !== null && /token budget|token cap/i.test(stopReason);
}

export function tokenCapUpgradeOptions(cap: TokenCap): readonly TokenCap[] {
  const current = cap.kind === TOKEN_CAP.capped ? cap.tokens : 0;
  const higher = TASK_TOKEN_CAP_CHOICES.filter((count) => count > current)
    .slice(0, 2)
    .map((tokens): TokenCap => ({ kind: TOKEN_CAP.capped, tokens }));
  return [...higher, { kind: TOKEN_CAP.uncapped }];
}

export function tokenCapLabel(cap: TokenCap): string {
  return cap.kind === TOKEN_CAP.uncapped ? "No cap" : compactCount(cap.tokens);
}

export function taskStatusSummary({
  item,
  state,
  run,
  stopState
}: {
  readonly item: SpaceTask;
  readonly state: WorkState;
  readonly run: TaskRun | undefined;
  readonly stopState: TaskStopState | undefined;
}): { readonly label: string; readonly meta: string | undefined } {
  if (stopState?.phase === "acknowledged") {
    return { label: "Stopping", meta: "Finishing the current step" };
  }
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  if (state === "working") {
    const started = run?.run.kind === TASK_RUN.running ? run.run.started_at : item.updated_at;
    return { label: STATE_LABEL.working, meta: formatRelativePast(started) };
  }
  if (state === "needs_you") {
    return { label: STATE_LABEL.needs_you, meta: formatRelativePast(item.updated_at) };
  }
  if (state === "waiting" || state === "deferred") {
    const meta =
      wakeAt !== null
        ? `Checks ${dayWordsInSentence(formatDayClock(new Date(wakeAt), new Date()))}`
        : formatRelativePastAgo(item.updated_at);
    return { label: STATE_LABEL[state], meta };
  }
  if (state === "on_hold") {
    return { label: STATE_LABEL.on_hold, meta: formatRelativePastAgo(item.updated_at) };
  }
  if (state === "stopped") {
    return { label: STATE_LABEL.stopped, meta: formatRelativePastAgo(item.updated_at) };
  }
  if (state === "done" || state === "cancelled") {
    const at =
      item.status === "done" || item.status === "cancelled" ? item.completed_at : item.updated_at;
    return { label: STATE_LABEL[state], meta: formatRelativePastAgo(at) };
  }
  return {
    label: STATE_LABEL.open,
    meta: formatRelativePastAgo(item.updated_at)
  };
}

export function taskWaitDescription(item: SpaceTask): string | null {
  const wait = waitOf(item);
  if (wait === "external") return WAIT_TITLE.external;
  return null;
}

export interface TaskHistoryRow {
  readonly id: string;
  readonly at: string;
  readonly verb: "Run" | "Edited" | "Question" | "Note" | null;
  readonly text: string;
  readonly source?: TaskOrigin | undefined;
}

function resolutionVerb(
  answer: Extract<
    RunQuestion["resolution"],
    { readonly kind: typeof QUESTION_RESOLUTION.resolved }
  >["answer"]
): string {
  switch (answer.kind) {
    case RUN_QUESTION_ANSWER.hold:
      return "Kept on hold";
    case RUN_QUESTION_ANSWER.cancel:
      return "Cancelled Task";
    case RUN_QUESTION_ANSWER.dismiss:
      return "Skipped";
    case RUN_QUESTION_ANSWER.text:
    case RUN_QUESTION_ANSWER.choice:
    case RUN_QUESTION_ANSWER.choices:
      return "Answered";
  }
}

export function taskHistoryRows(
  item: SpaceTask,
  events: SpaceWorkPage["events"],
  comments: SpaceWorkPage["comments"],
  questions: readonly RunQuestion[],
  source?: TaskOrigin | undefined
): TaskHistoryRow[] {
  const originText =
    item.created_by.kind === TASK_CREATOR.recorded && item.created_by.by === "user"
      ? "You started this"
      : "Started by Arden";
  return [
    {
      id: "capture",
      at: item.created_at,
      verb: null,
      text: source === undefined ? originText : "Started from",
      source
    },
    ...events
      .filter((event) => event.event_type !== "created" && event.event_type !== "scheduled")
      .map((event) => {
        const echo = event.event_type === "updated" && event.content.text === item.text;
        let verb: "Run" | "Edited" | null = null;
        if (RUN_EVENTS.has(event.event_type)) verb = "Run";
        else if (event.event_type === "updated" && !echo) verb = "Edited";
        return {
          id: `event:${event.event_id}`,
          at: event.created_at,
          verb,
          text: echo ? "Updated the brief" : taskHistoryText(event, item)
        };
      }),
    ...comments
      .filter((comment) => comment.item_id === item.item_id)
      .map((comment): TaskHistoryRow => ({
        id: `comment:${comment.comment_id}`,
        at: comment.created_at,
        verb: comment.kind === "ask" ? "Question" : "Note",
        text: comment.body
      })),
    ...questions.flatMap((question) =>
      question.resolution.kind === QUESTION_RESOLUTION.resolved
        ? [
            {
              id: question.question_id,
              at: question.resolution.resolved_at,
              verb: null,
              text: `${resolutionVerb(question.resolution.answer)}: ${question.content.prompt}`
            }
          ]
        : []
    )
  ].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

const linkLabel = (text: string) => text.replace(/[[\]]/g, "");

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function evidenceLink(taskRef: string, evidence: SpaceTaskEvidence): string | null {
  switch (evidence.kind) {
    case "attachment":
      return `[${linkLabel(evidence.name)}](${appDestinationHref({ kind: "task_file", task_ref: taskRef, attachment_id: evidence.attachment_id })})`;
    case "url":
      return `[${linkLabel(hostOf(evidence.url))}](<${evidence.url}>)`;
    case "file":
      return `[${linkLabel(evidence.path.split("/").at(-1) ?? evidence.path)}](<${evidence.path}>)`;
    case "tool_call":
      return null;
  }
}

function taskStateMarkdown(state: SpaceTaskState): string {
  const sections: [string, readonly string[]][] = [
    ["Done", state.done],
    ["In progress", state.in_progress.map((job) => job.what)],
    ["Decided", state.decided],
    ["Rejected", state.rejected.map((option) => `${option.option}: ${option.why}`)]
  ];
  return sections
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `#### ${title}\n\n${lines.map((line) => `- ${line}`).join("\n")}`)
    .join("\n\n");
}

export function taskRecord(item: SpaceTask): { text: string; at: string } | null {
  if (item.state.kind === TASK_STATE.unwritten || item.status === "done") return null;
  const text = taskStateMarkdown(item.state);
  return text === "" ? null : { text, at: item.state.written_at };
}

export const sameTokenCap = (left: TokenCap, right: TokenCap): boolean =>
  left.kind === TOKEN_CAP.capped
    ? right.kind === TOKEN_CAP.capped && left.tokens === right.tokens
    : right.kind === TOKEN_CAP.uncapped;

export function taskTokenCapChoices(
  cap: TokenCap,
  locked: boolean,
  setCap: (cap: TokenCap) => void
): MenuEntry[] {
  return [
    {
      id: "none",
      label: "No cap",
      checked: cap.kind === TOKEN_CAP.uncapped,
      disabled: locked,
      run: () => setCap({ kind: TOKEN_CAP.uncapped })
    },
    ...TASK_TOKEN_CAP_CHOICES.map((count) => ({
      id: String(count),
      label: compactCount(count),
      checked: cap.kind === TOKEN_CAP.capped && cap.tokens === count,
      disabled: locked,
      run: () => setCap({ kind: TOKEN_CAP.capped, tokens: count })
    }))
  ];
}
