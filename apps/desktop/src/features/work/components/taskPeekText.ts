import { dayWordsInSentence, formatDayClock } from "@arden-hq/std/time";
import { sessionById } from "@/stores/session-sets";
import type { SpaceTask } from "@/api/spaces";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { taskHistoryText } from "@/domain/task/taskHistory";
import { type TaskStopState, TASK_STOP_STATE_PHASE } from "@/stores/tasks";
import {
  HOME_CHAT,
  RUN_REF,
  RUN_RESULT,
  TASK_RUN,
  TASK_ACTIVITY,
  TASK_CREATOR,
  TASK_NEXT_ATTEMPT,
  TASK_SPACE,
  TASK_STOP,
  type SpaceTaskStopKind,
  type SpaceWorkPage,
  type TaskNextAttempt
} from "@arden-hq/protocol/spaces/work";
import {
  QUESTION_RESOLUTION,
  RUN_QUESTION_ANSWER,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import {
  SPACE_TASK_COMMENT_KIND,
  SPACE_TASK_CREATED_BY,
  SPACE_TASK_EVENT_TYPE
} from "@/lib/protocolValues/spaces";

function dayOf(at: string): string {
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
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

function whenOf(at: string): string {
  return formatDayClock(new Date(at), new Date());
}

export const taskFactWords = {
  created: (at: string) => `Created ${dayOf(at)}`,
  next: (at: string) => `Next check ${dayWordsInSentence(whenOf(at))}`,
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

function eventVerb(type: string, echo: boolean): "Run" | "Edited" | null {
  if (RUN_EVENTS.has(type)) return "Run";
  return type === SPACE_TASK_EVENT_TYPE.updated && !echo ? "Edited" : null;
}

// oxlint-disable-next-line arden/restricted-owner -- a question's verb on a Task, not a permission decision
function commentVerb(kind: string): "Ask" | "Note" {
  // oxlint-disable-next-line arden/restricted-owner -- the same verb
  return kind === SPACE_TASK_COMMENT_KIND.ask ? "Ask" : "Note";
}

type TaskRun = SpaceWorkPage["runs"][number];

export const taskRunning = (run: TaskRun | undefined): boolean =>
  run?.run.kind === TASK_RUN.running;

export function taskRunChatId(run: TaskRun): string | null {
  if (run.run.kind === TASK_RUN.none) return null;
  return run.run.chat_run.kind === RUN_REF.run ? run.run.chat_run.run_id : null;
}

export function taskRunResultText(run: TaskRun | undefined): string | null {
  return run?.run.kind === TASK_RUN.ended && run.run.result.kind === RUN_RESULT.result
    ? run.run.result.text
    : null;
}

export function taskRunEndedAt(run: TaskRun | undefined): string | null {
  return run?.run.kind === TASK_RUN.ended ? run.run.ended_at : null;
}

export function stopReasonOf(item: SpaceTask): string | null {
  return item.activity.kind === TASK_ACTIVITY.stopped &&
    item.activity.stop.kind === TASK_STOP.recorded
    ? item.activity.stop.reason
    : null;
}

export function stopKindOf(item: SpaceTask): SpaceTaskStopKind | null {
  return item.activity.kind === TASK_ACTIVITY.stopped &&
    item.activity.stop.kind === TASK_STOP.recorded
    ? item.activity.stop.stop_kind
    : null;
}

export function stopLabel(inFlight: boolean, stop: TaskStopState | undefined): string {
  if (inFlight) return "Stopping…";
  if (stop?.phase === TASK_STOP_STATE_PHASE.acknowledged) return "Winding down";
  return stop !== undefined ? "Retry Stop" : "Stop";
}

export interface TaskHistoryRow {
  readonly id: string;
  readonly at: string;
  // oxlint-disable-next-line arden/restricted-owner -- the same verb
  readonly verb: "Run" | "Edited" | "Ask" | "Note" | null;
  readonly text: string;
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
      text: `${item.created_by.kind === TASK_CREATOR.recorded && item.created_by.by === SPACE_TASK_CREATED_BY.user ? "You" : "Arden"} created this Task.${item.capture.reason ? ` ${item.capture.reason}` : ""}`
    },
    ...events
      .filter(
        (event) =>
          event.event_type !== SPACE_TASK_EVENT_TYPE.created &&
          event.event_type !== SPACE_TASK_EVENT_TYPE.scheduled
      )
      .map((event) => {
        const echo =
          event.event_type === SPACE_TASK_EVENT_TYPE.updated && event.content.text === item.text;
        return {
          id: `event:${event.event_id}`,
          at: event.created_at,
          verb: eventVerb(event.event_type, echo),
          text: echo ? "Edited the Task." : taskHistoryText(event, item)
        };
      }),
    ...comments
      .filter((comment) => comment.item_id === item.item_id)
      .map((comment) => ({
        id: `comment:${comment.comment_id}`,
        at: comment.created_at,
        verb: commentVerb(comment.kind),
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
