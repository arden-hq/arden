import { fetchInbox as fetchInboxApi } from "@/api/inbox";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { fetchLatestQuery } from "@/lib/data/queryClient";
import { getState } from "@/stores";

export function fetchInbox(): Promise<boolean> {
  return fetchLatestQuery(["inbox"], loadInbox).catch(
    () => getState().inbox.phase === LOAD_PHASE.ready
  );
}

async function loadInbox(): Promise<boolean> {
  const s = getState();
  if (s.inbox.phase !== LOAD_PHASE.ready) s.setInboxPhase("loading");
  try {
    s.inboxLoaded(await fetchInboxApi());
    return true;
  } catch {
    getState().setInboxPhase("error");
    return false;
  }
}
