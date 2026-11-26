import type { SpaceMarkColour, SpaceMarkLook } from "@arden-hq/protocol/spaces";
import { chosenColour } from "@/components/domain/space-mark/spaceLook";
import type { ValueTable } from "@/lib/valueTable";
import { MOBILE_ASK_KIND } from "@/lib/protocolValues/mobile";
import { useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { RecordTold } from "@/api/automationEvents";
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
import { useTimeout } from "@/lib/react/useTimeout";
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
import { useSubscription } from "@/lib/react/useSubscription";
import { useOnMount } from "@/lib/react/useOnMount";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { NOTCH_PANEL_KIND } from "@/features/notch/lib/notchPanel";

type Content =
  | { readonly kind: "list" }
  | { readonly kind: "card"; readonly place: NotchPlace; readonly chat: boolean }
  | { readonly kind: "ask"; readonly ask: NotchAsk };

const CONTENT_KIND: ValueTable<Content["kind"]> = { list: "list", ask: "ask", card: "card" };

const tintColour = (look: SpaceMarkLook | undefined): SpaceMarkColour | null =>
  look === undefined ? null : chosenColour(look);

export function Notch({ geometry }: { readonly geometry: NotchGeometry }): React.JSX.Element {
  const bridge = notchBridge();
  const [snapshot, setSnapshot] = useState<NotchSnapshot>(EMPTY_NOTCH_SNAPSHOT);
  const [sent, setSent] = useState<readonly NotchSent[]>([]);
  const [state, dispatch] = useReducer(notchPanelReducer, NOTCH_PANEL_START);
  const shape = useRef<NotchShapeHandle>(null);
  const { panel, peek } = state;
  const view = useMemo(() => notchView(snapshot), [snapshot]);
  const [lastOpen, setLastOpen] = useState<NotchPanel>(panel);
  if (panel.kind !== NOTCH_PANEL_KIND.closed && panel !== lastOpen) setLastOpen(panel);
  const content = contentOf(
    panel.kind === NOTCH_PANEL_KIND.closed ? lastOpen : panel,
    view,
    snapshot
  );
  const places = useMemo(
    () => new Map([...view.asks.map((item) => item.place), ...view.places].map((p) => [p.key, p])),
    [view]
  );

  const overview = useStore((store) => store.spaces.overview);
  const looks = useMemo(() => spaceLooksOf(overview?.spaces ?? []), [overview]);
  const spaceKeys = snapshot.spaces.spaces.map((space) => space.id).join("\n");
  useOnMount(warmMarks);
  useAsyncWork(() => fetchSpacesOverview(), [spaceKeys]);

  const cardSession = content.kind === CONTENT_KIND.card ? content.place.sessionId : undefined;
  const reads = useLatest({
    extra: [...(cardSession === undefined ? [] : [cardSession]), ...sent.map((m) => m.sessionId)],
    list: panel.kind === NOTCH_PANEL_KIND.list,
    shown: panel.kind === NOTCH_PANEL_KIND.card ? cardSession : undefined
  });
  const latest = useLatest(snapshot);
  const watcher = useRef<ReturnType<typeof watchNotchWork>>(undefined);
  useSubscription(() => {
    const told = async (event: RecordTold) => {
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
  useMirror(
    askKeys,
    (keys) => dispatch({ type: "asks", keys: keys === "" ? [] : keys.split("\n") }),
    {
      restartOn: [state.typing]
    }
  );
  const peekId = peek?.id;
  useTimeout(
    () => {
      if (peekId !== undefined) dispatch({ type: "peek-elapsed", id: peekId });
    },
    peekId === undefined ? null : PEEK_MS,
    { restartOn: [peekId] }
  );
  const notice = panel.kind === NOTCH_PANEL_KIND.card && panel.notice === true;
  useTimeout(() => dispatch({ type: "notice-elapsed" }), notice ? NOTICE_MS : null);
  const empty = view.listed.length === 0 && view.working.length === 0 && view.asks.length === 0;
  const open =
    panel.kind !== NOTCH_PANEL_KIND.closed &&
    !(content.kind === CONTENT_KIND.list && view.listed.length === 0);
  const hit = state.over && (open || !empty);
  useMirror(hit, (on) => notchBridge().setHit(on));
  useTimeout(() => dispatch({ type: "lingered" }), state.over ? null : LINGER_MS);
  const working = view.working.map((place) => place.key);
  const resting = state.resting && panel.kind === NOTCH_PANEL_KIND.closed;
  useTimeout(
    () => {
      hapticTickBridge()?.();
      dispatch({ type: "open", working });
    },
    resting ? REST_MS : null
  );

  const close = () => {
    dispatch({ type: "close" });
    void notchBridge().setTyping(false);
  };
  const closer = useLatest(close);
  useSubscription(() => notchBridge().onCancel(() => closer.current()), [closer]);
  useMirror(cardSession, (session) => {
    if (session !== undefined) watcher.current?.refresh();
  });

  const onTyping = (on: boolean) => dispatch({ type: "typing", on });
  const send = async (sessionId: string, text: string) => {
    const message = { sessionId, clientId: crypto.randomUUID(), text };
    setSent((list) => [...list, message]);
    if (panel.kind === NOTCH_PANEL_KIND.card && !panel.chat)
      shape.current?.swap(() => dispatch({ type: "show-chat" }));
    try {
      await sendChatMessageApi({ message: text, sessionId, clientId: message.clientId });
      refresh();
    } catch (cause) {
      setSent((list) => list.filter((item) => item.clientId !== message.clientId));
      throw cause;
    }
  };
  const move = (to: string | undefined, chat: boolean, commit: () => void) => {
    if (shape.current === null) commit();
    else shape.current.move(to, chat, commit);
  };

  const focused =
    state.focus !== undefined && working.includes(state.focus) ? state.focus : working[0];
  const peekPlace = peek === undefined ? undefined : noticePlace(snapshot, peek);
  const closedLead = peekPlace ?? view.asks[0]?.place.key ?? focused;
  const leadOf = (shown: Content): string | undefined => {
    if (shown.kind === CONTENT_KIND.ask) return shown.ask.place.key;
    return shown.kind === CONTENT_KIND.card ? shown.place.key : undefined;
  };
  const lead = open ? leadOf(content) : (closedLead ?? leadOf(content));
  const asking = new Map(
    view.asks.map((item): [string, PlaceState] => [
      item.place.key,
      item.ask.kind === MOBILE_ASK_KIND.approval ? "blocked" : "asking"
    ])
  );
  const faceState = (place: NotchPlace): PlaceState =>
    asking.get(place.key) ?? (place.working ? "working" : "idle");
  const tileKeys = new Set([
    ...working,
    ...view.asks.map((item) => item.place.key),
    ...(content.kind === CONTENT_KIND.list && open ? view.listed.map((place) => place.key) : []),
    ...(lead === undefined ? [] : [lead]),
    ...(peekPlace === undefined ? [] : [peekPlace])
  ]);
  const tiles = [...tileKeys].flatMap((key): NotchTile[] => {
    const place = places.get(key);
    return place === undefined
      ? []
      : [{ key, face: <PlaceFace place={place} state={faceState(place)} /> }];
  });

  const tintPlace = content.kind === CONTENT_KIND.card ? content.place : undefined;
  let tint: string | undefined;
  if (content.kind === CONTENT_KIND.ask) tint = "var(--warning)";
  else if (tintPlace?.spaceKey !== undefined)
    tint = spaceTint(tintPlace.spaceKey, tintColour(looks.get(tintPlace.spaceKey)));

  let tabs: ReactNode;
  if (content.kind === CONTENT_KIND.card)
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
  else if (peek !== undefined)
    trail = (
      <span key={peek.id} className="sr-only" role="status">
        Done
      </span>
    );
  else if (view.asks.length > 0) trail = <NotchSignal kind="asks" label="Waiting for you" />;

  let press: { label: string; onPress: () => void } | undefined;
  if (content.kind === CONTENT_KIND.card && !content.chat)
    press = {
      label: "Show the chat",
      onPress: () => shape.current?.swap(() => dispatch({ type: "show-chat" }))
    };
  else if (content.kind === CONTENT_KIND.card && content.place.sessionId !== undefined) {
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
        chat={content.kind === CONTENT_KIND.card && content.chat}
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
        {content.kind === CONTENT_KIND.ask && (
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
        {content.kind === CONTENT_KIND.card && (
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
        {content.kind === CONTENT_KIND.list && (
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

function contentOf(
  panel: NotchPanel,
  view: ReturnType<typeof notchView>,
  snapshot: Pick<NotchSnapshot, "spaces" | "conversations">
): Content {
  if (panel.kind === NOTCH_PANEL_KIND.ask) {
    const ask = view.asks.find((item) => item.key === panel.key);
    if (ask !== undefined) return { kind: "ask", ask };
  }
  if (panel.kind === NOTCH_PANEL_KIND.card) {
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
