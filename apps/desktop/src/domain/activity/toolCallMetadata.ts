import {
  MAX_TOOL_DISPLAY_TITLE_LENGTH,
  TOOL_DISPLAY_TITLE_ARGUMENT
} from "@arden-hq/protocol/chat";
import { toolDisplayTitle } from "@arden-hq/std/text";
import { parseCallArgs } from "@arden-hq/protocol/views";

export interface ProjectedToolCallArguments {
  args: string;
  displayTitle: string | null;
}

const sanitizeToolDisplayTitle = (value: unknown): string | undefined =>
  toolDisplayTitle(value, MAX_TOOL_DISPLAY_TITLE_LENGTH);

const JSON_CLOSERS: ReadonlySet<string> = new Set(["}", "]"]);
const JSON_WHITESPACE: ReadonlySet<string> = new Set([" ", "\n", "\r", "\t"]);

export function mayCloseJsonContainer(text: string): boolean {
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const character = text.charAt(at);
    if (JSON_CLOSERS.has(character)) return true;
    if (!JSON_WHITESPACE.has(character)) return false;
  }
  return false;
}

export function projectToolCallArguments(
  rawArgs: string | undefined,
  rawDisplayTitle?: unknown
): ProjectedToolCallArguments {
  const args = rawArgs ?? "";
  const metadataTitle = sanitizeToolDisplayTitle(rawDisplayTitle);
  if (!mayCloseJsonContainer(args)) return { args, displayTitle: metadataTitle || null };
  const record = parseCallArgs(args);
  if (!record || !Object.hasOwn(record, TOOL_DISPLAY_TITLE_ARGUMENT)) {
    return { args, displayTitle: metadataTitle || null };
  }
  const rawTitle = record[TOOL_DISPLAY_TITLE_ARGUMENT];
  const behaviorArgs = Object.fromEntries(
    Object.entries(record).filter(([key]) => key !== TOOL_DISPLAY_TITLE_ARGUMENT)
  );
  const displayTitle = sanitizeToolDisplayTitle(rawTitle) ?? metadataTitle;
  return {
    args: JSON.stringify(behaviorArgs),
    displayTitle: displayTitle || null
  };
}
