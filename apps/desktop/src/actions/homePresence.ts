import { homeRequests, runDecoders, runRoutes } from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { DOCUMENT_VISIBILITY_STATE } from "@/lib/desktop/bridgeValues";

export function startHomePresence(): () => void {
  const clientId = crypto.randomUUID();
  let sequence = 0;
  const send = (active: boolean) => {
    sequence += 1;
    void apiDecoded(runRoutes.homePresence, runDecoders.homePresence, {
      method: "POST",
      body: homeRequests.presence({ client_id: clientId, sequence, active }),
      timeout: 5_000
    }).catch(() => {});
  };
  const tick = () =>
    send(document.visibilityState === DOCUMENT_VISIBILITY_STATE.visible && document.hasFocus());
  const stopPoll = startVisiblePoll({
    run: () => {
      if (document.hasFocus()) send(true);
    },
    everyMs: 10_000,
    runNow: false
  });
  document.addEventListener("visibilitychange", tick);
  window.addEventListener("focus", tick);
  window.addEventListener("blur", tick);
  tick();
  return () => {
    stopPoll();
    document.removeEventListener("visibilitychange", tick);
    window.removeEventListener("focus", tick);
    window.removeEventListener("blur", tick);
    send(false);
  };
}
