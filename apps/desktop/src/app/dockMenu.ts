import {
  ACTIVITY_TEXT,
  SESSION_ACTIVITY,
  nameText,
  type SessionActivity,
  type SessionListItem
} from "@arden-hq/protocol/sessions";
import { useMemo } from "react";
import { automationsRemote } from "@/stores/server-lists";
import { navigateNewChat, navigateToSession } from "@/actions/navigation";
import { dockBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { type ActiveRow, activeChatsOf } from "@/domain/work/activeChats";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";

function activityDetail(activity: SessionActivity): string {
  if (activity.kind !== SESSION_ACTIVITY.running) return "";
  for (const op of activity.operations) {
    if (op.text.kind === ACTIVITY_TEXT.stated && op.text.text.trim() !== "") {
      return op.text.text.trim();
    }
  }
  if (activity.purpose.kind === ACTIVITY_TEXT.stated && activity.purpose.text.trim() !== "") {
    return activity.purpose.text.trim();
  }
  if (
    activity.run_purpose.kind === ACTIVITY_TEXT.stated &&
    activity.run_purpose.text.trim() !== ""
  ) {
    return activity.run_purpose.text.trim();
  }
  return "";
}

function wire(rows: readonly ActiveRow[], detailOf: (row: ActiveRow) => string) {
  return rows.map((row) => {
    const detail = detailOf(row);
    return {
      id: row.chat.session_id,
      name: nameText(row.chat.name) ?? "",
      ...(detail === "" ? {} : { detail })
    };
  });
}

function workingDetail(chat: SessionListItem): string {
  return activityDetail(chat.current_activity);
}

export function useDockMenu(): void {
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore((s) => s.inbox.view);
  const spaces = useStore((s) => s.spaces.overview?.spaces ?? null);
  const automations = automationsRemote.useValue();
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);

  useSubscription(() => {
    const bridge = dockBridge();
    if (!bridge) return;
    const offNew = bridge.onNewChat(() => void navigateNewChat());
    const offOpen = bridge.onOpenChat((sessionId) => {
      if (typeof sessionId === "string") void navigateToSession(sessionId);
    });
    return () => {
      offNew();
      offOpen();
    };
  }, []);

  const chats = useMemo(() => {
    const { yourTurn, working } = activeChatsOf({
      sessions,
      inbox,
      spaces,
      automations,
      workingIds,
      unreadIds
    });
    return {
      needsYou: wire(yourTurn, (row) => row.line),
      working: wire(working, (row) => workingDetail(row.chat))
    };
  }, [automations, spaces, inbox, sessions, unreadIds, workingIds]);

  useMirror(JSON.stringify(chats), () => dockBridge()?.setChats(chats));
}
