import { markdownWords } from "@arden-hq/protocol/chat";
import { cutText } from "@arden-hq/std/text";

const LINE_MAX = 180;

export function firstSentence(markdown: string): string {
  const plain = markdownWords(markdown);
  const sentence = plain.match(/^.+?[.!?](\s|$)/)?.[0]?.trim() ?? plain;
  return cutText(sentence, LINE_MAX);
}
