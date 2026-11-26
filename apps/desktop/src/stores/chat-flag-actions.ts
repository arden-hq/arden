import type { StoreSet } from "@/stores/store-set";
import type { Actions } from "@/stores/types";
import { tryPersistChildChatDraft } from "@/stores/child-chat-draft";

type ChatFlagActions = Pick<
  Actions,
  "setConnected" | "setError" | "setEditingId" | "setAgentChatPeek" | "setChildChatDraft"
>;

export function createChatFlagActions(set: StoreSet): ChatFlagActions {
  return {
    setConnected: (connected) => set({ connected }),
    setError: (error) => set({ error }),
    setEditingId: (editingId) => set({ editingId }),
    setAgentChatPeek: (agentChatPeek) => set({ agentChatPeek }),
    setChildChatDraft: (childChatDraft) => {
      if (tryPersistChildChatDraft(childChatDraft)) set({ childChatDraft });
    }
  };
}
