import type { RecordToldEvent } from "@arden-hq/protocol";
import { decodeAutomationEvent } from "@/api/automationEvents";
import { daemonClient } from "@/api/daemon";
import { fetchMobileConversation, fetchMobileHome, fetchMobileSpaces } from "@/api/mobile";
import { EMPTY_NOTCH_SNAPSHOT, notchSessions, type NotchSnapshot } from "./notchView";

const BUSY_MS = 3_000;
const IDLE_MS = 15_000;
const NUDGE_MS = 500;

/**
 * Keeps the notch's snapshot current until `stop`. It reads the phone views
 * (home, Spaces, and the conversation of every chat `reads` asks for: see `notchSessions`),
 * reads them again when the engine's event stream reports activity, and on a
 * timer in case the stream is down: every 3 s while something works or asks (or
 * the engine did not answer), every 15 s otherwise. `onTold` gets each
 * `record_told` event the stream carries.
 */
export function watchNotchWork({
  onSnapshot,
  onTold,
  reads
}: {
  readonly onSnapshot: (snapshot: NotchSnapshot) => void;
  readonly onTold: (event: RecordToldEvent) => void;
  readonly reads: () => Parameters<typeof notchSessions>[1];
}): { readonly stop: () => void; readonly refresh: () => void } {
  let stopped = false;
  let loading = false;
  let stale = false;
  let timer: number | undefined;
  let nudge: number | undefined;

  const load = async (): Promise<void> => {
    if (loading) {
      stale = true;
      return;
    }
    loading = true;
    window.clearTimeout(timer);
    let busy = true;
    try {
      const [home, spaces] = await Promise.all([fetchMobileHome(), fetchMobileSpaces()]);
      const { ids, busy: active } = notchSessions({ home, spaces }, reads());
      // A chat that cannot be read (deleted meanwhile) only loses its words.
      const read = await Promise.allSettled(ids.map((id) => fetchMobileConversation(id)));
      if (stopped) return;
      onSnapshot({
        home,
        spaces,
        conversations: new Map(
          read.flatMap((result, index) => {
            const id = ids[index];
            return result.status === "fulfilled" && id !== undefined
              ? [[id, result.value] as const]
              : [];
          })
        )
      });
      busy = active;
      activity.listen(spaces.cursor);
    } catch {
      // The engine is starting or restarting: show nothing and ask again soon.
      if (!stopped) onSnapshot(EMPTY_NOTCH_SNAPSHOT);
    } finally {
      loading = false;
    }
    if (stopped) return;
    if (stale) {
      stale = false;
      void load();
      return;
    }
    timer = window.setTimeout(() => void load(), busy ? BUSY_MS : IDLE_MS);
  };

  const activity = engineActivity((event) => {
    if (event !== undefined) onTold(event);
    nudge ??= window.setTimeout(() => {
      nudge = undefined;
      void load();
    }, NUDGE_MS);
  });

  void load();
  return {
    refresh: () => void load(),
    stop: () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(nudge);
      activity.stop();
    }
  };
}

/** This window's one event stream. A stream that ends is opened again by the next `listen`. */
function engineActivity(onActivity: (told: RecordToldEvent | undefined) => void): {
  readonly listen: (afterSeq: number) => void;
  readonly stop: () => void;
} {
  const events = daemonClient().events;
  let connection: Promise<string> | undefined;
  const unsubscribe = events.onData((payload) => {
    if (payload.failure !== undefined || payload.closed === true) {
      connection = undefined;
      return;
    }
    for (const raw of payload.events ?? []) {
      const event = decoded(raw);
      if (event === undefined || event.type === "stream_keepalive") continue;
      onActivity(event.type === "record_told" ? event : undefined);
    }
  });
  return {
    listen: (afterSeq) => {
      connection ??= events.connectAutomation(afterSeq);
    },
    stop: () => {
      unsubscribe();
      void connection?.then((id) => events.disconnect(id));
      connection = undefined;
    }
  };
}

function decoded(raw: unknown): ReturnType<typeof decodeAutomationEvent> | undefined {
  try {
    return decodeAutomationEvent(raw);
  } catch {
    // An event this build does not know is still activity elsewhere; it is not the notch's news.
    return undefined;
  }
}
