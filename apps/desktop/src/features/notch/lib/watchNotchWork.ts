import { PROMISE_SETTLED_STATUS } from "@/lib/desktop/bridgeValues";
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
import { AUTOMATION_EVENT_TYPE_2 } from "@/lib/protocolValues/events";

const RECENT_CHATS = 64;

const BUSY_MS = 3_000;
const IDLE_MS = 15_000;
const NUDGE_MS = 500;

type NotchReads = Parameters<typeof notchSessions>[1] & { readonly shown: string | undefined };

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
        listRecentPrimarySessionsApi(RECENT_CHATS).catch(() => [])
      ]);
      const running = runningChatsOf(sessions);
      const asked = reads();
      const { ids, busy: active } = notchSessions({ home, spaces, running }, asked);
      const read = await Promise.allSettled(ids.map((id) => fetchMobileConversation(id)));
      if (stopped) return;
      onSnapshot({
        home,
        spaces,
        running,
        conversations: new Map(
          read.flatMap((result, index) => {
            const id = ids[index];
            return result.status === PROMISE_SETTLED_STATUS.fulfilled && id !== undefined
              ? [[id, result.value] as const]
              : [];
          })
        )
      });
      busy = active || asked.shown !== undefined;
      activity.listen(spaces.cursor);
      activity.follow(asked.shown);
    } catch {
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
      if (fromChat) {
        onActivity(undefined);
        continue;
      }
      const event = decoded(raw);
      if (event === undefined || event.type === AUTOMATION_EVENT_TYPE_2.streamKeepalive) continue;
      onActivity(event.type === AUTOMATION_EVENT_TYPE_2.recordTold ? event : undefined);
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
    return undefined;
  }
}
