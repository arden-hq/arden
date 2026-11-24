import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { RecordToldEvent } from "@arden-hq/protocol";
import { cancelRun, sendChatMessageApi } from "@/api/chat";
import { fetchSpacesOverview } from "@/actions/spaces/records";
import { warmMarks } from "@/components/domain/space-mark/causticRenderer";
import { spaceLooksOf } from "@/components/domain/space-mark/spaceLook";
import { spaceTint } from "@/components/domain/space-mark/spacePalette";
import { SpaceLooks } from "@/components/domain/space-mark/spaceStates";
import { NotchBack, NotchHome, NotchSignal, NotchTab } from "@/components/layout/NotchParts";
import {
  NotchShape,
  type NotchGeometry,
  type NotchShapeHandle,
  type NotchTile
} from "@/components/layout/NotchShape";
import { hapticTickBridge, notchBridge } from "@/lib/desktop/bridge";
import { useLatest } from "@/lib/react/useLatest";
import { useStore } from "@/stores";
import {
  LINGER_MS,
  NOTCH_PANEL_START,
  NOTICE_MS,
  PEEK_MS,
  REST_MS,
  notchPanelReducer,
  type NotchPanel
} from "../lib/notchPanel";
import {
  EMPTY_NOTCH_SNAPSHOT,
  finishedOfEvent,
  notchView,
  noticePlace,
  placeOfSession,
  unlisted,
  type NotchAsk,
  type NotchPlace,
  type NotchSent,
  type NotchSnapshot
} from "../lib/notchView";
import { watchNotchWork } from "../lib/watchNotchWork";
import { AskCard } from "./AskCard";
import { PlaceCard } from "./PlaceCard";
import { PlaceFace, type PlaceState } from "./PlaceFace";
import { PlaceList } from "./PlaceList";

/** What the card holds, resolved against what the engine lists now. */
type Content =
  | { readonly kind: "list" }
  | { readonly kind: "card"; readonly place: NotchPlace; readonly chat: boolean }
  | { readonly kind: "ask"; readonly ask: NotchAsk };

/**
 * Arden in the notch: another view of the Spaces and chats Arden already has. It reads the
 * engine's phone views and answers into them; it never makes a chat or a Space.
 */
export function Notch({ geometry }: { readonly geometry: NotchGeometry }) {
  const bridge = notchBridge();
  const [snapshot, setSnapshot] = useState<NotchSnapshot>(EMPTY_NOTCH_SNAPSHOT);
  const [sent, setSent] = useState<readonly NotchSent[]>([]);
  const [state, dispatch] = useReducer(notchPanelReducer, NOTCH_PANEL_START);
  const shape = useRef<NotchShapeHandle>(null);
  const { panel, peek } = state;
  const view = useMemo(() => notchView(snapshot), [snapshot]);
  // What the card held stays drawn while it leaves.
  const [held, setHeld] = useState<NotchPanel>(panel);
  if (panel.kind !== "closed" && panel !== held) setHeld(panel);
  const content = contentOf(panel.kind === "closed" ? held : panel, view, snapshot);
  const places = useMemo(
    () => new Map([...view.asks.map((item) => item.place), ...view.places].map((p) => [p.key, p])),
    [view]
  );

  // The Spaces' looks, read the way the main window reads them: the overview, into the store.
  const overview = useStore((store) => store.spaces.overview);
  const looks = useMemo(() => spaceLooksOf(overview?.spaces ?? []), [overview]);
  const spaceKeys = snapshot.spaces.spaces.map((space) => space.id).join("\n");
  useEffect(warmMarks, []);
  useEffect(() => {
    void fetchSpacesOverview();
  }, [spaceKeys]);

  const cardSession = content.kind === "card" ? content.place.sessionId : undefined;
  const reads = useLatest({
    extra: [...(cardSession === undefined ? [] : [cardSession]), ...sent.map((m) => m.sessionId)],
    list: panel.kind === "list",
    shown: panel.kind === "card" ? cardSession : undefined
  });
  const latest = useLatest(snapshot);
  const watcher = useRef<ReturnType<typeof watchNotchWork>>(undefined);
  useEffect(() => {
    const told = async (event: RecordToldEvent) => {
      const inFront = await notchBridge()
        .inFront()
        .catch(() => false);
      const news = finishedOfEvent(event, { inFront });
      if (news === undefined) return;
      dispatch({
        type: "finished",
        opens: news.opens,
        peek: {
          id: news.id,
          place: placeOfSession(latest.current, news.sessionId),
          session: news.sessionId,
          failed: news.failed
        }
      });
    };
    const watch = watchNotchWork({
      onSnapshot: (next) => {
        setSnapshot(next);
        setSent((list) => unlisted(list, next.conversations));
      },
      onTold: (event) => void told(event),
      reads: () => reads.current
    });
    watcher.current = watch;
    return watch.stop;
  }, [reads, latest]);
  const refresh = () => watcher.current?.refresh();

  const askKeys = view.asks.map((item) => item.key).join("\n");
  useEffect(() => {
    dispatch({ type: "asks", keys: askKeys === "" ? [] : askKeys.split("\n") });
  }, [askKeys, state.typing]);
  const peekId = peek?.id;
  useEffect(() => {
    if (peekId === undefined) return;
    const timer = window.setTimeout(() => dispatch({ type: "peek-elapsed", id: peekId }), PEEK_MS);
    return () => window.clearTimeout(timer);
  }, [peekId]);
  // A card that opened for ended work closes by itself, unless the pointer came on it.
  const notice = panel.kind === "card" && panel.notice === true;
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => dispatch({ type: "notice-elapsed" }), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // With nothing to list and nothing asked the notch stays shut and lets clicks through.
  const empty = view.listed.length === 0 && view.working.length === 0 && view.asks.length === 0;
  const open = panel.kind !== "closed" && !(content.kind === "list" && view.listed.length === 0);
  const hit = state.over && (open || !empty);
  useEffect(() => {
    notchBridge().setHit(hit);
    if (state.over) return;
    const timer = window.setTimeout(() => dispatch({ type: "lingered" }), LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [state.over, hit]);
  const working = view.working.map((place) => place.key);
  const workingNow = useLatest(working);
  // The pointer rests on the closed body: it opens after a moment, not at a touch.
  const resting = state.resting && panel.kind === "closed";
  useEffect(() => {
    if (!resting) return;
    const timer = window.setTimeout(() => {
      // The owner opened it with the pointer: one trackpad tick, as boring.notch gives.
      hapticTickBridge()?.();
      dispatch({ type: "open", working: workingNow.current });
    }, REST_MS);
    return () => window.clearTimeout(timer);
  }, [resting, workingNow]);
  const close = () => {
    dispatch({ type: "close" });
    void notchBridge().setTyping(false);
  };
  const closer = useLatest(close);
  useEffect(() => notchBridge().onCancel(() => closer.current()), [closer]);
  // A chat that opens is read at once, not on the next tick.
  useEffect(() => {
    if (cardSession !== undefined) watcher.current?.refresh();
  }, [cardSession]);

  const onTyping = (on: boolean) => dispatch({ type: "typing", on });
  const send = async (sessionId: string, text: string) => {
    const message = { sessionId, clientId: crypto.randomUUID(), text };
    setSent((list) => [...list, message]);
    // From the short card a message opens the chat; the field keeps the keys.
    if (panel.kind === "card" && !panel.chat)
      shape.current?.swap(() => dispatch({ type: "show-chat" }));
    try {
      await sendChatMessageApi({ message: text, sessionId, clientId: message.clientId });
      refresh();
    } catch (cause) {
      setSent((list) => list.filter((item) => item.clientId !== message.clientId));
      throw cause;
    }
  };
  /** Runs a change of place through the shape's move, or at once when the shape is not there. */
  const move = (to: string | undefined, chat: boolean, commit: () => void) => {
    if (shape.current === null) commit();
    else shape.current.move(to, chat, commit);
  };

  // The mark beside the camera: work that just ended, then who waits, then who works.
  const focused =
    state.focus !== undefined && working.includes(state.focus) ? state.focus : working[0];
  const peekPlace = peek === undefined ? undefined : noticePlace(snapshot, peek);
  const closedLead = peekPlace ?? view.asks[0]?.place.key ?? focused;
  const leadOf = (shown: Content): string | undefined => {
    if (shown.kind === "ask") return shown.ask.place.key;
    return shown.kind === "card" ? shown.place.key : undefined;
  };
  const lead = open ? leadOf(content) : (closedLead ?? leadOf(content));
  const asking = new Map(
    view.asks.map((item): [string, PlaceState] => [
      item.place.key,
      item.ask.kind === "approval" ? "blocked" : "asking"
    ])
  );
  const faceState = (place: NotchPlace): PlaceState =>
    asking.get(place.key) ?? (place.working ? "working" : "idle");
  const tileKeys = new Set([
    ...working,
    ...view.asks.map((item) => item.place.key),
    ...(content.kind === "list" && open ? view.listed.map((place) => place.key) : []),
    ...(lead === undefined ? [] : [lead]),
    ...(peekPlace === undefined ? [] : [peekPlace])
  ]);
  const tiles = [...tileKeys].flatMap((key): NotchTile[] => {
    const place = places.get(key);
    return place === undefined
      ? []
      : [{ key, face: <PlaceFace place={place} state={faceState(place)} /> }];
  });

  const tintPlace = content.kind === "card" ? content.place : undefined;
  let tint: string | undefined;
  if (content.kind === "ask") tint = "var(--warning)";
  else if (tintPlace?.spaceKey !== undefined)
    tint = spaceTint(tintPlace.spaceKey, looks.get(tintPlace.spaceKey)?.colour ?? null);

  // On a card the way to every Space is always there, and the working ones follow it.
  let tabs: ReactNode;
  if (content.kind === "card")
    tabs = [
      <NotchBack
        key="back"
        label="Spaces"
        onBack={() => move(undefined, false, () => dispatch({ type: "back" }))}
      />,
      ...(view.working.length > 1 ? view.working : []).map((place) => (
        <NotchTab
          key={place.key}
          name={place.name}
          current={place.key === content.place.key}
          onPick={() => {
            if (place.key !== content.place.key)
              move(place.key, false, () => dispatch({ type: "focus", place: place.key }));
          }}
        >
          <NotchHome place={place.key} size="tab">
            <PlaceFace place={place} state="working" />
          </NotchHome>
        </NotchTab>
      ))
    ];

  let trail: ReactNode;
  if (peek?.failed === true) trail = <NotchSignal key={peek.id} kind="failed" label="Failed" />;
  // Work that ended well has no mark, only the glow: a screen reader still hears it.
  else if (peek !== undefined)
    trail = (
      <span key={peek.id} className="sr-only" role="status">
        Done
      </span>
    );
  else if (view.asks.length > 0) trail = <NotchSignal kind="asks" label="Waiting for you" />;

  // The tile: on the short card it shows the whole chat, in the chat it opens Arden.
  let press: { label: string; onPress: () => void } | undefined;
  if (content.kind === "card" && !content.chat)
    press = {
      label: "Show the chat",
      onPress: () => shape.current?.swap(() => dispatch({ type: "show-chat" }))
    };
  else if (content.kind === "card" && content.place.sessionId !== undefined) {
    const sessionId = content.place.sessionId;
    press = {
      label: "Open in Arden",
      onPress: () => {
        void bridge.openChat(sessionId);
        close();
      }
    };
  }

  return (
    <SpaceLooks value={looks}>
      <NotchShape
        ref={shape}
        geometry={geometry}
        open={open}
        chat={content.kind === "card" && content.chat}
        active={closedLead !== undefined || peek !== undefined}
        nudge={resting || (peek !== undefined && !open)}
        shake={peek?.failed === true ? peek.id : undefined}
        glow={peek?.failed === false ? peek.id : undefined}
        tiles={tiles}
        lead={lead}
        press={open ? press : undefined}
        trail={trail}
        tabs={tabs}
        tint={tint}
        onPointerOver={(over) =>
          dispatch(over ? { type: "pointer", over, empty } : { type: "pointer", over })
        }
        onPress={() => {
          if (resting) hapticTickBridge()?.();
          dispatch({ type: "open", working });
        }}
        onEscape={close}
      >
        {content.kind === "ask" && (
          <AskCard
            key={content.ask.key}
            shown={content.ask}
            onTyping={onTyping}
            onSettled={(approved) => {
              dispatch({
                type: "settled",
                key: content.ask.key,
                peek: approved
                  ? { id: content.ask.key, place: content.ask.place.key, failed: false }
                  : undefined
              });
              refresh();
            }}
          />
        )}
        {content.kind === "card" && (
          <PlaceCard
            key={content.place.key}
            place={content.place}
            chat={content.chat}
            conversation={
              content.place.sessionId === undefined
                ? undefined
                : snapshot.conversations.get(content.place.sessionId)
            }
            sent={sent.filter((message) => message.sessionId === content.place.sessionId)}
            onTyping={onTyping}
            onSend={(text) =>
              content.place.sessionId === undefined
                ? Promise.resolve()
                : send(content.place.sessionId, text)
            }
            onStop={() => {
              if (content.place.sessionId !== undefined)
                void cancelRun(null, content.place.sessionId).then(refresh, () => undefined);
            }}
          />
        )}
        {content.kind === "list" && (
          <PlaceList
            places={view.listed}
            onOpen={(place) =>
              move(place.key, true, () => dispatch({ type: "open-place", place: place.key }))
            }
          />
        )}
      </NotchShape>
    </SpaceLooks>
  );
}

/** A panel against the view: a place or an ask that is gone falls back to the list. */
function contentOf(
  panel: NotchPanel,
  view: ReturnType<typeof notchView>,
  snapshot: Pick<NotchSnapshot, "spaces" | "conversations">
): Content {
  if (panel.kind === "ask") {
    const ask = view.asks.find((item) => item.key === panel.key);
    if (ask !== undefined) return { kind: "ask", ask };
  }
  if (panel.kind === "card") {
    const key = noticePlace(snapshot, panel) ?? panel.place;
    const place =
      view.places.find((item) => item.key === key) ??
      view.asks.find((item) => item.place.key === key)?.place;
    if (place !== undefined)
      return {
        kind: "card",
        place: { ...place, sessionId: panel.session ?? place.sessionId },
        chat: panel.chat
      };
  }
  return { kind: "list" };
}
