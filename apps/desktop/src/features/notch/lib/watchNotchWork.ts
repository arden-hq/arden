import { after, type Cancel } from "@/lib/dom/schedule";
import type { RecordToldEvent } from "@arden-hq/protocol";
import { decodeAutomationEvent } from "@/api/automationEvents";
import { daemonClient } from "@/api/daemon";
import { fetchMobileConversation, fetchMobileHome, fetchMobileSpaces } from "@/api/mobile";
import { listRecentPrimarySessionsApi } from "@/api/sessions";
import {
  EMPTY_NOTCH_SNAPSHOT,
  notchSessions,
  runningChatsOf,
  type NotchSnapshot
} from "./notchView";

/** How many recent chats are read to find the one that runs in each Space. */
const RECENT_CHATS = 64;

const BUSY_MS = 3_000;
const IDLE_MS = 15_000;
const NUDGE_MS = 500;

/** What the notch asks to read: `notchSessions`' input, and the chat it shows, if any. */
type NotchReads = Parameters<typeof notchSessions>[1] & { readonly shown: string | undefined };

/**
 * Keeps the notch's snapshot current until `stop`. It reads the phone views
 * (home, Spaces, and the conversation of every chat `reads` asks for: see `notchSessions`),
 * reads them again when the engine reports activity, and on a timer in case a stream is
 * down: every 3 s while something works or asks, a chat is shown, or the engine did not
 * answer; every 15 s otherwise. Activity is the engine's bus, plus the shown chat's own
 * stream: the bus does not carry a chat's messages, so without it a reply in a quiet chat
 * showed up to 15 s late. `onTold` gets each `record_told` event the bus carries.
 */
export function watchNotchWork({
  onSnapshot,
  onTold,
  reads
}: {
  readonly onSnapshot: (snapshot: NotchSnapshot) => void;
  readonly onTold: (event: RecordToldEvent) => void;
  readonly reads: () => NotchReads;
}): { readonly stop: () => void; readonly refresh: () => void } {
  let stopped = false;
  let loading = false;
  let stale = false;
  let cancelNext: Cancel | undefined;
  let nudge: Cancel | undefined;

  const load = async (): Promise<void> => {
    if (loading) {
      stale = true;
      return;
    }
    loading = true;
    cancelNext?.();
    let busy = true;
    try {
      const [home, spaces, sessions] = await Promise.all([
        fetchMobileHome(),
        fetchMobileSpaces(),
        // Without the list a working Space still shows, on its own conversation.
        listRecentPrimarySessionsApi(RECENT_CHATS).catch(() => [])
      ]);
      const running = runningChatsOf(sessions);
      const asked = reads();
      const { ids, busy: active } = notchSessions({ home, spaces, running }, asked);
      // A chat that cannot be read (deleted meanwhile) only loses its words.
      const read = await Promise.allSettled(ids.map((id) => fetchMobileConversation(id)));
      if (stopped) return;
      onSnapshot({
        home,
        spaces,
        running,
        conversations: new Map(
          read.flatMap((result, index) => {
            const id = ids[index];
            return result.status === "fulfilled" && id !== undefined
              ? [[id, result.value] as const]
              : [];
          })
        )
      });
      busy = active || asked.shown !== undefined;
      activity.listen(spaces.cursor);
      activity.follow(asked.shown);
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
    cancelNext = after(busy ? BUSY_MS : IDLE_MS, () => void load());
  };

  const activity = engineActivity((event) => {
    if (event !== undefined) onTold(event);
    nudge ??= after(NUDGE_MS, () => {
      nudge = undefined;
      void load();
    });
  });

  void load();
  return {
    refresh: () => void load(),
    stop: () => {
      stopped = true;
      cancelNext?.();
      nudge?.();
      activity.stop();
    }
  };
}

/**
 * This window's event streams: the engine's bus, and the stream of the one chat the notch
 * shows. A stream that ends is opened again by the next `listen` or `follow`.
 */
function engineActivity(onActivity: (told: RecordToldEvent | undefined) => void): {
  readonly listen: (afterSeq: number) => void;
  readonly follow: (sessionId: string | undefined) => void;
  readonly stop: () => void;
} {
  const events = daemonClient().events;
  let bus: string | undefined;
  let chat: { readonly sessionId: string; readonly id: string } | undefined;
  const unsubscribe = events.onData((payload) => {
    const fromBus = payload.connectionId === bus;
    const fromChat = payload.connectionId === chat?.id;
    if (!fromBus && !fromChat) return;
    if (payload.failure !== undefined || payload.closed === true) {
      if (fromBus) bus = undefined;
      else chat = undefined;
      return;
    }
    for (const raw of payload.events ?? []) {
      // The chat's events are its own kind, not the bus's: any one of them is activity.
      if (fromChat) {
        onActivity(undefined);
        continue;
      }
      const event = decoded(raw);
      if (event === undefined || event.type === "stream_keepalive") continue;
      onActivity(event.type === "record_told" ? event : undefined);
    }
  });
  const close = (id: string | undefined) => {
    if (id !== undefined) void events.disconnect(id);
  };
  let opening = 0;
  return {
    listen: (afterSeq) => {
      if (bus !== undefined) return;
      bus = "";
      void events.connectAutomation(afterSeq).then(
        (id) => (bus = id),
        () => (bus = undefined)
      );
    },
    follow: (sessionId) => {
      if (chat?.sessionId === sessionId) return;
      close(chat?.id);
      chat = undefined;
      if (sessionId === undefined) return;
      const ticket = ++opening;
      void events.connectSession(sessionId).then(
        (id) => {
          if (ticket === opening) chat = { sessionId, id };
          else close(id);
        },
        () => undefined
      );
    },
    stop: () => {
      unsubscribe();
      opening += 1;
      close(bus);
      close(chat?.id);
      bus = undefined;
      chat = undefined;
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
