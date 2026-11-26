import { UI_ROLE } from "@/stores/message-types";
import { Plug } from "@/components/icons";
import { DoneActionCards } from "@/components/domain/DoneActionCards";
import { connectionDoneAction } from "@/domain/approval/doneAction";
import { entryAnimation, useRoleMessage } from "@/features/chat/lib/messageShared";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

export function ConnectionRow({ id }: { id: string }): React.JSX.Element | null {
  const message = useRoleMessage(id, UI_ROLE.user);
  const connection = message?.connection;
  if (message === undefined || connection == null) return null;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>
      <DoneActionCards
        glyph={<Plug aria-hidden />}
        actions={[connectionDoneAction(connection)]}
        fresh={entryAnimation(message, "board-arrive") !== undefined}
      />
    </ChatGroupSource>
  );
}
