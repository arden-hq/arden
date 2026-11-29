import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { SPACE_UNSEEN } from "@arden-hq/protocol/spaces";
import { fetchSpacesOverview } from "@/actions/spaces/records";
import { markSessionReadApi } from "@/api/sessions";
import { setState } from "@/stores";

interface SessionReadIntent {
  inFlight: Promise<void> | null;
  retryAfterFlight: boolean;
}

const intentsBySession = new Map<string, SessionReadIntent>();

function applyReadResult(
  sessionId: string,
  result: Awaited<ReturnType<typeof markSessionReadApi>>
): boolean {
  let refreshSpaceOverview = false;
  setState((state) => {
    refreshSpaceOverview =
      !result.has_unread &&
      (state.sessions.some(
        (row) => row.session_id === sessionId && spaceIdOf(row.space) !== null && row.has_unread
      ) ||
        Boolean(
          state.spaces.overview?.unseen.some((entry) => entry.session_id === sessionId) ||
          state.spaces.overview?.spaces.some(
            (space) =>
              space.unseen.kind === SPACE_UNSEEN.unseen && space.unseen.session_id === sessionId
          )
        ));
    return {
      sessions: state.sessions.map((row) =>
        row.session_id === sessionId && row.has_unread !== result.has_unread
          ? { ...row, has_unread: result.has_unread }
          : row
      )
    };
  });
  return refreshSpaceOverview;
}

function pumpReadIntent(sessionId: string, intent: SessionReadIntent): Promise<void> {
  if (intent.inFlight) {
    intent.retryAfterFlight = true;
    return intent.inFlight;
  }

  const task = (async () => {
    try {
      const result = await markSessionReadApi(sessionId);
      const refreshSpaceOverview = applyReadResult(sessionId, result);
      if (refreshSpaceOverview) await fetchSpacesOverview();
    } finally {
      intent.inFlight = null;
      if (intent.retryAfterFlight) {
        intent.retryAfterFlight = false;
        await pumpReadIntent(sessionId, intent);
      }
    }
  })();
  intent.inFlight = task;
  return task;
}

export function markConversationRead(sessionId: string): Promise<void> {
  let intent = intentsBySession.get(sessionId);
  if (!intent) {
    intent = { inFlight: null, retryAfterFlight: false };
    intentsBySession.set(sessionId, intent);
  }
  return pumpReadIntent(sessionId, intent);
}
