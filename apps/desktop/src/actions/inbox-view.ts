import { RefreshQueue } from "@/lib/data/refreshQueue";
import { fetchInbox as fetchInboxApi } from "@/api/inbox";
import { getState } from "@/stores";
import { LOAD_PHASE } from "@/lib/data/loadView";

const refreshes = new RefreshQueue<string>();
export function fetchInbox(): Promise<boolean> {
  return refreshes
    .invalidate("inbox", async () => {
      await loadInbox();
    })
    .then(() => getState().inbox.phase === LOAD_PHASE.ready);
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
