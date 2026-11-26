import { TOKEN_CAP } from "@arden-hq/protocol/settings";
import { cutText, firstLine } from "@arden-hq/std/text";
import { quoted } from "@arden-hq/std/count";
import {
  HOME_CHAT,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CHANGE,
  type SpaceTask,
  type TaskChange,
  isTaskUnfinished,
  workDecoders,
  workRequests,
  workRoutes
} from "@arden-hq/protocol/spaces/work";
import { apiDecoded } from "@/api/core";
import { getState } from "@/stores";
import { changeTask, refreshTasks, useTaskStore } from "@/stores/tasks";
import { appendError, appendStatus } from "@/actions/_shared";
import { userErrorText } from "@/lib/format/userErrorText";
import { sendMessage } from "@/actions/send-message";
import { STATE_LABEL, stateOf } from "@/domain/work/workState";
import { SPACE_TASK_RUNS_IN } from "@/lib/protocolValues/spaces";

function chatTaskOf(tasks: Iterable<SpaceTask>, sessionId: string | null): SpaceTask | undefined {
  if (sessionId === null) return undefined;
  for (const task of tasks)
    if (
      task.runs_in === SPACE_TASK_RUNS_IN.chat &&
      task.home_chat.kind === HOME_CHAT.chat &&
      task.home_chat.session_id === sessionId &&
      isTaskUnfinished(task.status)
    )
      return task;
  return undefined;
}

const currentChatTask = (): SpaceTask | undefined =>
  chatTaskOf(useTaskStore.getState().tasks.values(), getState().currentSessionId);

function namedRequest(request: string): ReadonlyArray<TaskChange> {
  const trimmed = request.trim();
  const first = firstLine(trimmed);
  const text = cutText(first, 80);
  return [
    { kind: TASK_CHANGE.text, text },
    {
      kind: TASK_CHANGE.body,
      body:
        trimmed === text ? { kind: TASK_BODY.plain } : { kind: TASK_BODY.detailed, text: trimmed }
    }
  ];
}

export async function startChatTask(request: string): Promise<void> {
  const sessionId = getState().currentSessionId;
  if (!sessionId || !request.trim()) return;
  try {
    const current = currentChatTask();
    if (current) {
      await changeTask(current, namedRequest(request));
      return;
    }
    const task = await apiDecoded(workRoutes.chatTask(sessionId), workDecoders.task, {
      method: "POST",
      body: workRequests.createChatTask({
        request: request.trim(),
        token_budget: { kind: TOKEN_CAP.uncapped }
      })
    });
    await refreshTasks({ sessionId });
    if (task.runs_in === SPACE_TASK_RUNS_IN.background)
      appendStatus(`Started ${quoted(task.text)}. Arden works on it in the background.`);
  } catch (error) {
    appendError(userErrorText(error));
  }
}

const KEEP_GOING_REQUEST = "Keep working on what we are doing in this chat until it is done.";

export async function askToKeepGoing(): Promise<void> {
  const current = currentChatTask();
  if (current) {
    appendStatus(`Working on: ${current.text} (${STATE_LABEL[stateOf(current)]})`);
    return;
  }
  await sendMessage(KEEP_GOING_REQUEST);
}

const CHANGE = { pause: "pause", resume: "resume", complete: "complete", clear: "clear" } as const;
type Change = (typeof CHANGE)[keyof typeof CHANGE];
const CHANGES: ReadonlySet<unknown> = new Set(Object.values(CHANGE));

export function isChatTaskChange(value: unknown): value is Change {
  return CHANGES.has(value);
}

export async function changeChatTask(change: Change): Promise<void> {
  const current = currentChatTask();
  if (!current) {
    appendStatus("This chat works on no Task. Start one with /goal and what to work on.");
    return;
  }
  const patch: ReadonlyArray<TaskChange> = (() => {
    switch (change) {
      case CHANGE.pause:
        return [{ kind: TASK_CHANGE.status, status: "deferred" }];
      case CHANGE.resume:
        return current.block.kind === TASK_BLOCK.blocked
          ? [
              { kind: TASK_CHANGE.status, status: "open" },
              { kind: TASK_CHANGE.block, block: { kind: TASK_BLOCK.unblocked } }
            ]
          : [{ kind: TASK_CHANGE.status, status: "open" }];
      case CHANGE.complete:
        return [{ kind: TASK_CHANGE.status, status: "done" }];
      case CHANGE.clear:
        return [{ kind: TASK_CHANGE.status, status: "cancelled" }];
    }
  })();
  try {
    await changeTask(current, patch);
  } catch (error) {
    appendError(userErrorText(error));
  }
}
