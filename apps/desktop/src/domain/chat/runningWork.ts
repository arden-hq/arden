import { countOf, listWords, quoted } from "@arden-hq/std/count";
import type { ChatRunningWork } from "@arden-hq/protocol/sessions";
import type { AskQuestion } from "@/lib/desktop/ask";

export interface BusyChat {
  readonly name: string;
  readonly running: ChatRunningWork;
}

const NAMED_CHATS = 3;

function runningWorkWords(running: ChatRunningWork): string {
  const kinds: ReadonlyArray<readonly [number, string]> = [
    [running.agents, "agent"],
    [running.automations, "Automation run"],
    [running.workflows, "workflow"],
    [running.commands, "terminal command"]
  ];
  return listWords([
    ...(running.replies === 0
      ? []
      : [running.replies === 1 ? "Arden’s reply" : countOf(running.replies, "reply")]),
    ...kinds.filter(([n]) => n > 0).map(([n, noun]) => countOf(n, noun))
  ]);
}

const ACTION = { archive: "archive", delete: "delete" } as const;
type Action = (typeof ACTION)[keyof typeof ACTION];

export function stopRunningQuestion(
  chats: ReadonlyArray<BusyChat>,
  action: Action,
  space?: string
): AskQuestion {
  const confirmLabel = action === ACTION.archive ? "Stop and archive" : "Stop and delete";
  const [only] = chats;
  if (space !== undefined) {
    const named = chats.slice(0, NAMED_CHATS).map((chat) => quoted(chat.name));
    const more = chats.length - named.length;
    return {
      title: `Stop running work and archive ${quoted(space)}?`,
      message:
        chats.length === 1 && only !== undefined
          ? `Still running in ${quoted(only.name)}: ${runningWorkWords(only.running)}.`
          : `Still running in ${chats.length} chats: ${listWords(more === 0 ? named : [...named, `${more} more`])}.`,
      confirmLabel
    };
  }
  if (chats.length === 1 && only !== undefined) {
    return {
      title:
        action === ACTION.archive
          ? `Stop running work and archive ${quoted(only.name)}?`
          : `Stop running work and delete ${quoted(only.name)} for good?`,
      message: `Still running: ${runningWorkWords(only.running)}.`,
      confirmLabel
    };
  }
  const named = chats.slice(0, NAMED_CHATS).map((chat) => quoted(chat.name));
  const more = chats.length - named.length;
  const names = more === 0 ? named : [...named, `${more} more`];
  return {
    title:
      action === ACTION.archive
        ? `Stop running work and archive ${chats.length} chats?`
        : `Stop running work and delete ${chats.length} chats for good?`,
    message: `Still running in ${chats.length} chats: ${listWords(names)}.`,
    confirmLabel
  };
}
