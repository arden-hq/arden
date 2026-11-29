import { fetchInbox as fetchInboxApi } from "@/api/inbox";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { fetchLatestQuery } from "@/lib/data/queryClient";
import { getState } from "@/stores";

export function fetchInbox(): Promise<boolean> {
  const s = getState();
  if (s.inbox.phase !== LOAD_PHASE.ready) s.setInboxPhase("loading");
  return fetchLatestQuery(["inbox"], () => fetchInboxApi(), {
    land: (view) => getState().inboxLoaded(view)
  }).then(
    () => true,
    () => {
      getState().setInboxPhase("error");
      return false;
    }
  );
}
