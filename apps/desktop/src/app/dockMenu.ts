import { activeRunId, nameText, type SessionListItem } from "@arden-hq/protocol/sessions";
import { useMemo } from "react";
import { automationsRemote } from "@/stores/server-lists";
import { navigateToSession } from "@/actions/navigation";
import { viewState } from "@/stores/view";
import {
  conversationActivity,
  type ConversationActivityState
} from "@/domain/run/conversationActivity";
import { dockBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { type ActiveRow, activeChatsOf } from "@/domain/work/activeChats";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";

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

function workingDetail(state: ConversationActivityState, chat: SessionListItem): string {
  const subject = conversationActivity({
    state,
    sessionId: chat.session_id,
    runId: activeRunId(chat.run)
  });
  if (subject.kind === "idle") return "";
  if (subject.delegated === "waiting") return "Waiting";
  if (subject.delegated === "stopping") return "Stopping";
  if (subject.kind === "delegated") return subject.purpose ?? subject.fallbackPurpose ?? "";
  return subject.purpose ?? "";
}

export function useDockMenu(): void {
  const sessions = useStore((s) => s.sessions);
  const backgroundAgents = useStore((s) => s.backgroundAgents);
  const running = useStore((s) => s.running);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const currentRunId = useStore((s) => s.currentRunId);
  const acceptedRunObservation = useStore((s) => s.acceptedRunObservation);
  const inbox = useStore((s) => s.inbox.view);
  const spaces = useStore((s) => s.spaces.overview?.spaces ?? null);
  const automations = automationsRemote.useValue();
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);

  useSubscription(() => {
    const bridge = dockBridge();
    if (!bridge) return;
    const offNew = bridge.onNewSpace(() => viewState().openNewSpace());
    const offOpen = bridge.onOpenChat((sessionId) => {
      if (typeof sessionId === "string") void navigateToSession(sessionId);
    });
    return () => {
      offNew();
      offOpen();
    };
  }, []);

  const chats = useMemo(() => {
    const activityState: ConversationActivityState = {
      sessions,
      backgroundAgents,
      running,
      currentSessionId,
      currentRunId,
      acceptedRunObservation
    };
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
      working: wire(working, (row) => workingDetail(activityState, row.chat))
    };
  }, [
    acceptedRunObservation,
    automations,
    backgroundAgents,
    currentRunId,
    currentSessionId,
    inbox,
    running,
    sessions,
    spaces,
    unreadIds,
    workingIds
  ]);

  useMirror(JSON.stringify(chats), () => dockBridge()?.setChats(chats));
}
