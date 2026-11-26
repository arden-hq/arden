import { LINK, type LinkedChat, type LinkedTask } from "@arden-hq/protocol";

export function linkedChatId(chat: LinkedChat): string | null {
  return chat.kind === LINK.chat ? chat.session_id : null;
}

export function linkedItemId(task: LinkedTask): string | null {
  return task.kind === LINK.task ? task.item_id : null;
}
