import { conversationSessionIdOf } from "@/api/spaces";
import { refreshCachedSessionHistory } from "@/actions/history";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { getState } from "@/stores";

export function prefetchSession(sessionId: string): Promise<void> {
  const state = getState();
  if (state.currentSessionId === sessionId) return Promise.resolve();
  if (state.sessionCache.get(sessionId)?.sessionView.historyLoadedFor === sessionId)
    return Promise.resolve();
  return refreshCachedSessionHistory(sessionId).then(
    () => undefined,
    () => undefined
  );
}

export async function prefetchSpace(key: string): Promise<void> {
  if (!getState().spaces.detailByKey[key] && !(await fetchSpaceDetail(key))) return;
  const conversation = conversationSessionIdOf(getState().spaces.detailByKey[key]);
  if (conversation) await prefetchSession(conversation);
}
