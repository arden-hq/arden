import { nameText } from "@arden-hq/protocol/sessions";
import { useMemo } from "react";
import { senderRowModel, type SenderRowModel } from "@/domain/chat/senders";
import { useMessage } from "@/features/chat/lib/messageShared";
import { useStore } from "@/stores";
import { sessionByRef } from "@/stores/session-sets";

export function useSenderRow(id: string): SenderRowModel | null {
  const message = useMessage(id);
  const modelled = useMemo(() => senderRowModel(message), [message]);
  const ref = modelled?.sessionRef ?? null;
  const known = useStore((s) => (ref === null ? undefined : sessionByRef(s.sessions, ref)));
  return useMemo(() => {
    if (!modelled || !known) return modelled;
    return {
      ...modelled,
      name: modelled.name === ref ? nameText(known.name)?.trim() || modelled.name : modelled.name,
      sessionId: known.session_id
    };
  }, [modelled, known, ref]);
}
