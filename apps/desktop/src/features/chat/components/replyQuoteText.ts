import {
  attachedFileNames,
  markdownWords,
  splitAttachedFiles,
  type ChatReplyContext
} from "@arden-hq/protocol/chat";

export function contentExcerpt(content: string, images = 0): string {
  const { text, files } = splitAttachedFiles(content);
  const words = markdownWords(text);
  if (words.length > 0) return words;
  const names = attachedFileNames(files);
  if (names.length > 0 || images === 0) return names;
  return images === 1 ? "Image" : `${images} images`;
}

export function replyExcerpt(replyTo: ChatReplyContext): string {
  return contentExcerpt(replyTo.content);
}
