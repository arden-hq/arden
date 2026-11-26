import { cutText, firstLine } from "@arden-hq/std/text";
import { quoted } from "@arden-hq/std/count";
import type { SpaceTask, UpdateSpaceTaskPatch } from "@arden-hq/protocol/spaces/work";
import {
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

function chatTaskOf(tasks: Iterable<SpaceTask>, sessionId: string | null): SpaceTask | undefined {
  if (sessionId === null) return undefined;
  for (const task of tasks)
    if (
      task.runs_in === "chat" &&
      task.home_session_id === sessionId &&
      isTaskUnfinished(task.status)
    )
      return task;
  return undefined;
}

const currentChatTask = (): SpaceTask | undefined =>
  chatTaskOf(useTaskStore.getState().tasks.values(), getState().currentSessionId);

function namedRequest(request: string): Pick<UpdateSpaceTaskPatch, "text" | "body"> {
  const trimmed = request.trim();
  const first = firstLine(trimmed);
  const text = cutText(first, 80);
  return { text, body: trimmed === text ? null : trimmed };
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
      body: workRequests.createChatTask({ request: request.trim() })
    });
    await refreshTasks({ sessionId });
    if (task.runs_in === "background")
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

export async function changeChatTask(
  change: "pause" | "resume" | "complete" | "clear"
): Promise<void> {
  const current = currentChatTask();
  if (!current) {
    appendStatus("This chat works on no Task. Start one with /goal and what to work on.");
    return;
  }
  const patch: UpdateSpaceTaskPatch = (() => {
    switch (change) {
      case "pause":
        return { status: "deferred" };
      case "resume":
        return current.blocked ? { status: "open", blocked: false } : { status: "open" };
      case "complete":
        return { status: "done" };
      case "clear":
        return { status: "cancelled" };
    }
  })();
  try {
    await changeTask(current, patch);
  } catch (error) {
    appendError(userErrorText(error));
  }
}
