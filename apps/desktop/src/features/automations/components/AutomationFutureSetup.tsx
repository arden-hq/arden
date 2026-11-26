import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { sessionById } from "@/stores/session-sets";
import { useState, type JSX } from "react";
import type { AutomationChatChoice } from "@arden-hq/protocol/automations";
import type { SessionListItem } from "@/api/types";
import { ChevronRight, MessageSquare } from "@/components/icons";
import { Input } from "@/components/ui/Input";
import { chatSpaceName } from "@/domain/chat/chatPlace";
import { chatName, isConversationSession } from "@/domain/chat/sessionPresentation";
import { chatRowLabel } from "@/features/automations/hooks/useRunSetupReads";
import { SEPARATOR } from "@/lib/menu/model";
import { SetupMenuRow } from "./AutomationSetupRows";
import { AUTOMATION_CHAT_CHOICE_KIND } from "@/lib/protocolValues/automations";

const LISTED_CHATS = 8;

export function AutomationChatRow({
  choice,
  sessions,
  spaceNames,
  disabled,
  onChange,
  onOpenChat
}: {
  choice: AutomationChatChoice;
  sessions: ReadonlyArray<SessionListItem>;
  spaceNames: Readonly<Record<string, string>>;
  disabled: boolean;
  onChange: (choice: AutomationChatChoice) => void;
  onOpenChat?: (() => void) | undefined;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const chosen =
    choice.kind === AUTOMATION_CHAT_CHOICE_KIND.yours
      ? (sessionById(sessions, choice.session_id) ?? null)
      : null;
  const spaceOf = (session: SessionListItem): string | undefined =>
    chatSpaceName(chatName(session), spaceNameOf(session)) ?? undefined;
  const spaceNameOf = (session: SessionListItem): string | undefined => {
    const spaceId = spaceIdOf(session.space);
    return spaceId === null ? undefined : spaceNames[spaceId];
  };
  const needle = query.trim().toLocaleLowerCase();
  const chats = sessions
    .filter(
      (session) =>
        isConversationSession(session) &&
        (needle === "" || chatName(session).toLocaleLowerCase().includes(needle))
    )
    .slice(0, LISTED_CHATS);
  const chosenSpace = chosen === null ? undefined : spaceOf(chosen);
  const label = chatRowLabel(choice, chosen);

  const pick = (next: AutomationChatChoice) => {
    setQuery("");
    if (
      next.kind !== choice.kind ||
      (next.kind === AUTOMATION_CHAT_CHOICE_KIND.yours && chosen?.session_id !== next.session_id)
    )
      onChange(next);
  };

  return (
    <SetupMenuRow
      icon={MessageSquare}
      label="Chat"
      set={choice.kind === AUTOMATION_CHAT_CHOICE_KIND.yours}
      value={
        <>
          {label}
          {chosenSpace && <em> in {chosenSpace}</em>}
        </>
      }
      title={chosenSpace ? `${label} in ${chosenSpace}` : label}
      menuLabel="Automation chat"
      disabled={disabled}
      entries={[
        {
          id: "own",
          label: "Its own chat",
          hint: "Just for this automation",
          checked: choice.kind === AUTOMATION_CHAT_CHOICE_KIND.own,
          run: () => pick({ kind: "own" })
        },
        SEPARATOR,
        { id: "yours", type: "heading", label: "Or one of your chats" },
        {
          id: "search",
          type: "field",
          node: (
            <Input
              size="sm"
              aria-label="Search chats"
              placeholder="Search chats"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )
        },
        ...chats.map((session) => ({
          id: session.session_id,
          label: chatName(session),
          suffix: spaceOf(session),
          checked:
            choice.kind === AUTOMATION_CHAT_CHOICE_KIND.yours &&
            choice.session_id === session.session_id,
          run: () => pick({ kind: "yours", session_id: session.session_id })
        })),
        ...(chats.length === 0
          ? [{ id: "none", type: "heading" as const, label: "No matching chats" }]
          : []),
        ...(onOpenChat
          ? [
              { id: "open-sep", type: "separator" as const },
              { id: "open", label: "Open chat", icon: ChevronRight, run: onOpenChat }
            ]
          : [])
      ]}
    />
  );
}
