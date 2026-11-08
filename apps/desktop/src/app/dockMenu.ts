import { useEffect, useMemo, useRef } from "react";
import { automationsRemote } from "@/stores/server-lists";
import { navigateNewChat, navigateToSession } from "@/actions/navigation";
import { dockBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { type ActiveRow, activeChatsOf } from "@/domain/work/activeChats";

const wire = (rows: readonly ActiveRow[]) =>
  rows.map((row) => ({ id: row.chat.session_id, name: row.chat.name ?? "" }));

export function useDockMenu(): void {
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore((s) => s.inbox.view);
  const spaces = useStore((s) => s.spaces.overview?.spaces);
  const automations = automationsRemote.useValue();
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);

  useEffect(() => {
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
    return { needsYou: wire(yourTurn), working: wire(working) };
  }, [automations, spaces, inbox, sessions, unreadIds, workingIds]);

  const sent = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = JSON.stringify(chats);
    if (key === sent.current) return;
    sent.current = key;
    dockBridge()?.setChats(chats);
  }, [chats]);
}
