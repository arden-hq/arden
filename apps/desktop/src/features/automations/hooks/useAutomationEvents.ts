import { useCallback, useRef, useState } from "react";
import { daemonClient } from "@/api/daemon";
import type { AutomationEvent } from "@/api/automationEvents";
import { fetchInbox } from "@/actions/inbox-view";
import { refreshSessions } from "@/actions/session-roster";
import { serviceBridge } from "@/lib/desktop/bridge";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";
import { serviceLifecycle } from "@/lib/desktop/serviceLifecycle";
import { AUTOMATION_EVENT_TYPE_2 } from "@/lib/protocolValues/events";
import { useSubscription } from "@/lib/react/useSubscription";
import { useStore } from "@/stores";
import { refreshPlanLimits } from "@/stores/plan-limits";
import { refreshQuestions } from "@/stores/questions";
import { sessionPages } from "@/stores/session-pages";
import {
  handleAutomationEvent,
  readActiveRunsSnapshot,
  syncActiveRunsSnapshot
} from "./automationEventProjection";
import { runDesktopAutomationEventStreamLoop } from "./desktopEventStream";

interface AutomationEventSequencerOptions {
  apply: (event: AutomationEvent) => void | Promise<void>;
  onApplied: (event: AutomationEvent) => void;
  onFailure: (error: unknown) => void;
}

function createAutomationEventSequencer({
  apply,
  onApplied,
  onFailure
}: AutomationEventSequencerOptions) {
  let chain: Promise<void> = Promise.resolve();
  let failed = false;

  return {
    enqueue(event: AutomationEvent): void {
      if (failed) return;
      chain = chain.then(async () => {
        await apply(event);
        onApplied(event);
      });
      void chain.catch((error: unknown) => {
        if (failed) return;
        failed = true;
        onFailure(error);
      });
    },
    settled(): Promise<void> {
      return chain;
    }
  };
}

function keepCursorOnProjectionFailure(): void {}

function shouldApplyDesktopAutomationEventAfterSnapshot(event: AutomationEvent): boolean {
  return (
    !("replay" in event && event.replay) ||
    (event.type !== AUTOMATION_EVENT_TYPE_2.sessionCreated &&
      event.type !== AUTOMATION_EVENT_TYPE_2.sessionActivity &&
      event.type !== AUTOMATION_EVENT_TYPE_2.sessionBlockingWork)
  );
}

export function useAutomationEvents(): () => void {
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const cursorRef = useRef<number | undefined>(undefined);
  const permanentFailureRef = useRef(false);

  useSubscription(() => {
    const desktopEvents = daemonClient().events;
    if (permanentFailureRef.current) return;
    const controller = new AbortController();
    let disposed = false;
    let restartingAfterReset = false;
    const store = () => useStore.getState();

    const sequencer = createAutomationEventSequencer({
      apply: async (event) => {
        if (!shouldApplyDesktopAutomationEventAfterSnapshot(event)) return;
        const reconciliation = handleAutomationEvent(event);
        if (reconciliation) await reconciliation;
      },
      onApplied: (event) => {
        if (restartingAfterReset) return;
        const seq =
          event.type === AUTOMATION_EVENT_TYPE_2.streamKeepalive ? event.latest_seq : event.seq;
        if (seq !== undefined) {
          cursorRef.current =
            event.type === AUTOMATION_EVENT_TYPE_2.streamReset
              ? seq
              : Math.max(cursorRef.current ?? 0, seq);
        }
      },
      onFailure: (error) => {
        if (disposed) return;
        permanentFailureRef.current = true;
        console.error("[arden] Global update projection failed", error);
        store().automationStreamFailed("Updates couldn’t be read.");
        controller.abort();
      }
    });

    const handle = (event: AutomationEvent): boolean => {
      if (restartingAfterReset) return false;
      if (event.type === AUTOMATION_EVENT_TYPE_2.streamReset) {
        restartingAfterReset = true;
        sequencer.enqueue(event);
        void sequencer.settled().then(() => {
          if (disposed) return;
          cursorRef.current = event.seq;
          controller.abort();
          setReconnectNonce((nonce) => nonce + 1);
        }, keepCursorOnProjectionFailure);
        return false;
      }
      sequencer.enqueue(event);
      return true;
    };

    const onConnect = async () => {
      await sequencer.settled();
      const [activeRuns] = await Promise.all([
        readActiveRunsSnapshot(),
        refreshSessions(),
        sessionPages.refreshObserved(),
        fetchInbox(),
        refreshQuestions(),
        refreshPlanLimits()
      ]);
      if (activeRuns !== null) syncActiveRunsSnapshot(activeRuns);
    };
    const onError = (issue: { kind: OnErrorKind; message: string }) => {
      if (disposed) return;
      switch (issue.kind) {
        case ON_ERROR_KIND.invalid:
          permanentFailureRef.current = true;
          console.error("[arden] Global update stream failed", issue.message);
          store().automationStreamFailed("Updates couldn’t be read.");
          return;
        case ON_ERROR_KIND.unavailable:
          store().automationStreamFailed("Updates are unavailable.");
          return;
        case ON_ERROR_KIND.transient:
          store().automationStreamStale();
      }
    };

    void runDesktopAutomationEventStreamLoop({
      desktopEvents,
      signal: controller.signal,
      getAfterSeq: () => cursorRef.current,
      onConnecting: () => store().automationStreamConnecting(),
      onConnect,
      onHealthy: () => {
        if (!disposed) store().automationStreamConnected();
      },
      onEvent: handle,
      onError
    });

    return () => {
      disposed = true;
      controller.abort();
      store().automationStreamIdle();
    };
  }, [reconnectNonce]);

  return useCallback(() => {
    permanentFailureRef.current = false;
    setReconnectNonce((nonce) => nonce + 1);
    if (serviceLifecycle.getSnapshot()?.status === SERVICE_STATUS.failed) {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => {
          console.error("[arden] Local service retry failed", error);
        });
    }
  }, []);
}

const ON_ERROR_KIND = {
  transient: "transient",
  unavailable: "unavailable",
  invalid: "invalid"
} as const;
type OnErrorKind = (typeof ON_ERROR_KIND)[keyof typeof ON_ERROR_KIND];
