import { APPROVAL_ASKER } from "@arden-hq/protocol/chat";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import type { SpacesOverview } from "@/api/spaces";
import type { InboxView } from "@/api/inbox";
import type { Automation, SessionListItem } from "@/api/types";
import { isConversationSession } from "@/domain/chat/sessionPresentation";
import { approvalsOf, rowTitle } from "@/domain/inbox/inboxView";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { RUN_APPROVAL_WORK_KIND } from "@/lib/protocolValues/runs";

export type ActiveRow = {
  readonly chat: SessionListItem;
  readonly line: string;
  readonly at: string;
};

export type ActiveChats = {
  readonly yourTurn: readonly ActiveRow[];
  readonly working: readonly ActiveRow[];
  readonly unread: readonly ActiveRow[];
};

export function activeChatsOf(input: {
  readonly sessions: readonly SessionListItem[];
  readonly inbox: InboxView | null;
  readonly spaces: SpacesOverview["spaces"] | null;
  readonly automations: readonly Automation[] | null;
  readonly workingIds: ReadonlySet<string>;
  readonly unreadIds: ReadonlySet<string>;
}): ActiveChats {
  const { sessions, inbox, spaces, workingIds, unreadIds } = input;
  const automations = input.automations ?? [];
  const spaceTitle = (chat: SessionListItem) =>
    spaces?.find((space) => space.key === spaceIdOf(chat.space))?.title ?? "Not in a space";
  const byId = new Map(sessions.map((chat) => [chat.session_id, chat]));
  const asked = new Set<string>();
  const yourTurn: ActiveRow[] = [];
  for (const approval of inbox ? approvalsOf(inbox) : []) {
    const chat = byId.get(approval.destination_session_id);
    if (!chat || asked.has(chat.session_id)) continue;
    asked.add(chat.session_id);
    const work = approval.asker.kind === APPROVAL_ASKER.work ? approval.asker.work : undefined;
    const automation =
      work?.kind === RUN_APPROVAL_WORK_KIND.automation
        ? automations.find((row) => row.task_id === work.automation_id)?.name
        : undefined;
    const what =
      automation === undefined
        ? inlineLabel(rowTitle(approval))
        : `${automation}: ${inlineLabel(rowTitle(approval))}`;
    yourTurn.push({ chat, line: `${what}, ${spaceTitle(chat)}`, at: approval.at });
  }
  const listed = sessions.filter(isConversationSession);
  const working = listed
    .filter((chat) => workingIds.has(chat.session_id) && !asked.has(chat.session_id))
    .map((chat) => ({ chat, line: spaceTitle(chat), at: chat.last_activity }));
  const unread = listed
    .filter(
      (chat) =>
        unreadIds.has(chat.session_id) &&
        !workingIds.has(chat.session_id) &&
        !asked.has(chat.session_id)
    )
    .map((chat) => ({ chat, line: spaceTitle(chat), at: chat.last_activity }));
  return { yourTurn, working, unread };
}
