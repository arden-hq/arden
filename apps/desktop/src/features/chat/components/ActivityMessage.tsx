import { UI_ROLE } from "@/stores/message-types";
import { useStore } from "@/stores";
import { memo } from "react";
import { useRoleMessage } from "@/features/chat/lib/messageShared";
import { WorkEvidence } from "@/features/chat/components/WorkEvidence";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

export const ActivityMessage = memo(function ActivityMessage({ id }: { id: string }) {
  const sessionId = useStore((state) => state.currentSessionId);
  const message = useRoleMessage(id, UI_ROLE.activity);
  if (!message) return null;
  const items = message.activity.items;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>
      <WorkEvidence items={items} sessionId={sessionId} messageId={id} />
    </ChatGroupSource>
  );
});
