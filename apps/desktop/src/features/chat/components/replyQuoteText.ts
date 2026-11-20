import { UI_ROLE } from "@/stores/types";
import {
  attachedFileNames,
  markdownWords,
  splitAttachedFiles,
  type ChatReplyContext
} from "@arden-hq/protocol/chat";

export function replyAuthor(replyTo: ChatReplyContext): string {
  return replyTo.role === UI_ROLE.assistant ? "Arden" : "You";
}

export function replyExcerpt(replyTo: ChatReplyContext): string {
  const { text, files } = splitAttachedFiles(replyTo.content);
  const words = markdownWords(text);
  return words.length > 0 ? words : attachedFileNames(files);
}
