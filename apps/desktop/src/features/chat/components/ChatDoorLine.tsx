import { sessionByRef } from "@/stores/session-sets";
import { useStore } from "@/stores";
import { DoneActionCards } from "@/components/domain/DoneActionCards";
import { chatDoorDoneAction } from "@/domain/approval/doneAction";
import { NewLineFor } from "./CommunicationRow";

export type ChatDoorVerb = "Continued in" | "Sent to";

export function ChatDoorLine({
  verb,
  sessionRef,
  name,
  recordKeys = [],
  fresh = false
}: {
  verb: ChatDoorVerb;
  sessionRef: string | null;
  name: string | undefined;
  recordKeys?: readonly string[];
  fresh?: boolean;
}): React.JSX.Element {
  const liveName = useStore((s) =>
    sessionRef === null ? undefined : sessionByRef(s.sessions, sessionRef)?.name?.trim()
  );
  const shown = liveName || name?.trim() || "another chat";
  return (
    <>
      <NewLineFor recordKey={recordKeys} />
      <DoneActionCards
        actions={[chatDoorDoneAction(verb, shown, sessionRef)]}
        fresh={fresh}
        recordKeys={recordKeys}
      />
    </>
  );
}
