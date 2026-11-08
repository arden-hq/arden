import { RailPlaceHead } from "@/components/layout/RailPlace";
import { ActiveSection } from "@/components/workspace/ActiveSection";
import { useMemo } from "react";
import { automationsRemote } from "@/stores/server-lists";
import { useStore } from "@/stores";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { activeChatsOf } from "@/domain/work/activeChats";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ROW_REACH } from "@/components/ui/ListRow";
import { railDot } from "@/components/workspace/RailDot";
import { RailList } from "@/components/layout/RailList";

export function ActivePlace() {
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore((s) => s.inbox.view);
  const spaces = useStore((s) => s.spaces.overview?.spaces);
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);
  const automations = automationsRemote.useValue();
  const { yourTurn, working, unread } = useMemo(
    () => activeChatsOf({ sessions, inbox, spaces, automations, workingIds, unreadIds }),
    [automations, spaces, inbox, sessions, unreadIds, workingIds]
  );

  const quiet = yourTurn.length === 0 && working.length === 0 && unread.length === 0;
  return (
    <>
      <RailPlaceHead
        content={{
          kind: "heading",
          title: "Active",
          mark: <span />,
          markData: railDot("calm").markData,
          detail: quiet ? "Nothing running" : "Across all spaces"
        }}
      />
      <EdgeScroll className={`sidebar-place__scroll workspace-rail__scroll ${ROW_REACH}`}>
        <RailList kind="sections">
          <ActiveSection title="Approvals" rows={yourTurn} kind="ask" />
          <ActiveSection title="Working" rows={working} kind="working" />
          <ActiveSection title="Unread" rows={unread} kind="unread" />
        </RailList>
      </EdgeScroll>
    </>
  );
}
