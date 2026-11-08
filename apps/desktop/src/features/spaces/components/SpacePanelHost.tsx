import { useEffect, useState } from "react";
import { useStore } from "@/stores";
import { closeSpacePanel, useSpacePanelStore } from "@/stores/space-panel";
import { useTaskStore } from "@/stores/tasks";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { SpacePeek } from "./SpacePeek";

export function SpacePanelHost() {
  const spaceKey = useSpacePanelStore((state) => state.spaceKey);
  const sessionId = useStore((s) => s.currentSessionId);
  const [openedOver, setOpenedOver] = useState(sessionId);
  const [shownKey, setShownKey] = useState(spaceKey);
  if (spaceKey !== null && spaceKey !== shownKey) setShownKey(spaceKey);
  if (spaceKey === null && openedOver !== sessionId) setOpenedOver(sessionId);
  useEffect(() => {
    if (spaceKey !== null && openedOver !== sessionId) closeSpacePanel();
  }, [spaceKey, openedOver, sessionId]);
  useEffect(() => {
    if (spaceKey !== null) void fetchSpaceDetail(spaceKey);
  }, [spaceKey]);
  const taskPeekOpen = useTaskStore((state) => state.peekId !== null);
  useEffect(() => {
    if (taskPeekOpen) closeSpacePanel();
  }, [taskPeekOpen]);
  const name = useStore((s) =>
    shownKey === null ? undefined : s.spaces.recordsById[shownKey]?.name
  );
  if (shownKey === null) return null;
  return (
    <SpacePeek
      spaceKey={shownKey}
      name={name ?? "Space"}
      open={spaceKey !== null && openedOver === sessionId}
      onClose={closeSpacePanel}
    />
  );
}
