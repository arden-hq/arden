import { appDestinationHref } from "@/lib/navigation/appDestination";
import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat";
import {
  QUESTION_RESOLUTION,
  RUN_QUESTION_ANSWER,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { TOKEN_CAP, type TokenCap } from "@arden-hq/protocol/settings";
import {
  HOME_CHAT,
  RUN_REF,
  RUN_RESULT,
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
  type TaskBody,
  type TaskNextAttempt
} from "@arden-hq/protocol/spaces/work";
import { compactCount } from "@arden-hq/std/count";
import { dayWordsInSentence, formatDayClock } from "@arden-hq/std/time";
import type { SessionListItem } from "@/api/types";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { TASK_TOKEN_CAP_CHOICES } from "@/domain/run/tokenCaps";
import { taskHistoryText } from "@/domain/task/taskHistory";
import type { TaskMeaning } from "@/domain/task/taskTruth";
import { markdownTaskItems } from "@/lib/markdown/markdownTasks";
import type { MenuEntry } from "@/lib/menu/model";
import { sessionById } from "@/stores/session-sets";
import type { TaskStopState } from "@/stores/tasks";

export const TICKET_REST = 416;
export const TICKET_MAX = 640;

export type TaskPeekTab = "updates" | "note";
export type TaskPeekContentTo = "steps" | "criteria";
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
  return runWords.trim() === cardText?.trim() ? null : runWords;
}

export function isSpaceChat(sessions: readonly SessionListItem[], sessionId: string): boolean {
  const chat = sessionById(sessions, sessionId);
  return chat !== undefined && isSpaceConversation(chat);
}

const dayOf = (at: string): string =>
  new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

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

export const taskFactWords = {
  created: (at: string) => `Created ${dayOf(at)}`,
  next: (at: string) =>
    `Next check ${dayWordsInSentence(formatDayClock(new Date(at), new Date()))}`,
  wakes: (next: TaskNextAttempt) =>
    `Wakes ${next.kind === TASK_NEXT_ATTEMPT.at ? dayOf(next.at) : "when you reopen it"}`,
  steps: (done: number, total: number) => `${done} of ${total} steps`,
  criteria: (met: number, total: number) => `${met} of ${total} done when met`,
  runs: (count: number) => `${count} ${count === 1 ? "run" : "runs"}`,
  suggested: "Suggested by Arden"
};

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

export const taskRunEndedAt = (run: TaskRun | undefined): string | null =>
  run?.run.kind === TASK_RUN.ended ? run.run.ended_at : null;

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

export interface TaskHistoryRow {
  readonly id: string;
  readonly at: string;
  // oxlint-disable-next-line arden/restricted-owner -- a question's verb on a Task, not a permission decision
  readonly verb: "Run" | "Edited" | "Ask" | "Note" | null;
  readonly text: string;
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
  questions: readonly RunQuestion[]
): TaskHistoryRow[] {
  return [
    {
      id: "capture",
      at: item.created_at,
      verb: null,
      text: `${item.created_by.kind === TASK_CREATOR.recorded && item.created_by.by === "user" ? "You" : "Arden"} created this Task.${item.capture.reason ? ` ${item.capture.reason}` : ""}`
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
          text: echo ? "Edited the Task." : taskHistoryText(event, item)
        };
      }),
    ...comments
      .filter((comment) => comment.item_id === item.item_id)
      .map((comment): TaskHistoryRow => ({
        id: `comment:${comment.comment_id}`,
        at: comment.created_at,
        // oxlint-disable-next-line arden/restricted-owner -- a question's verb on a Task, not a permission decision
        verb: comment.kind === "ask" ? "Ask" : "Note",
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

export function recordNextMeaning(item: SpaceTask, lifecycle: TaskMeaning): TaskMeaning {
  const next =
    item.status === "open" && item.state.kind === TASK_STATE.written
      ? item.state.next[0]
      : undefined;
  if (next === undefined || lifecycle.kind === "actionable" || item.owner !== "worker")
    return lifecycle;
  return { ...lifecycle, actor: "Arden", action: /[.!?]$/.test(next) ? next : `${next}.` };
}
