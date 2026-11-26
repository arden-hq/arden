import { after, afterFrames, type Cancel } from "@/lib/dom/schedule";
import { useCallback, useRef, useState } from "react";
import { landOnChatMatch } from "@/lib/navigation/chatLanding";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useStore } from "@/stores";
import { useViewStore } from "@/stores/view";
import { findInChatApi } from "@/api/sessions";
import { loadHistoryAround } from "@/actions/sessions";
import { Button } from "@/components/ui/Button";
import { FindBar } from "@/components/ui/FindBar";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { clearFindRanges, collectFindRanges, paintFindRanges } from "@/lib/dom/findHighlights";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useElementBinding, useMutationObserver } from "@/lib/react/observeLayout";
import { useTimeout } from "@/lib/react/useTimeout";
import {
  activeMarkIndex,
  findMatches,
  firstFindIndex,
  landingTurns,
  rowsForStoredMessage,
  stepFindIndex,
  type FindMatch
} from "@/features/chat/lib/chatFind";
import { registerChatFindHost, type FindOpening } from "@/features/chat/lib/chatFindRequest";
import { useSubscription } from "@/lib/react/useSubscription";
import { useOnMount } from "@/lib/react/useOnMount";
import { useLatest } from "@/lib/react/useLatest";

const FIND_DEBOUNCE_MS = 150;
const REPAINT_MS = 100;
const LANDING_INTERRUPTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

interface Found {
  readonly sessionId: string;
  readonly query: string;
  readonly matches: readonly FindMatch[];
}

interface Target {
  readonly sessionId: string;
  readonly messageId: string;
  readonly occurrence: number;
}

/** Find in the open chat. A find across all chats is ChatSearchPalette. */
export function ChatFindBar({ sessionId }: { sessionId: string | null }): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | undefined>(undefined);
  const [active, setActive] = useState(0);
  const [target, setTarget] = useState<Target | undefined>(undefined);
  /** A message the find opened for: it lands there, not on the newest match. */
  const [landOn, setLandOn] = useState<{ readonly messageId: string } | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelLandingRef = useRef<(() => void) | undefined>(undefined);
  const [landings] = useState(landingTurns);
  const openChatSearch = useViewStore((state) => state.openChatSearch);
  const shown = open && sessionId !== null;
  const trimmed = query.trim();
  const current =
    found !== undefined && found.query === trimmed && found.sessionId === sessionId
      ? found
      : undefined;
  const total = current?.matches.length ?? 0;

  const openRef = useLatest(shown);
  const openFind = useCallback(({ query: typed, messageId }: FindOpening) => {
    setOpen(true);
    setLandOn(messageId === undefined ? undefined : { messageId });
    if (typed !== undefined) setQuery(typed);
    afterFrames(1, () => inputRef.current?.select());
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setFound(undefined);
    setTarget(undefined);
    cancelLandingRef.current?.();
    cancelLandingRef.current = undefined;
    landings.cancel();
    clearFindRanges();
  }, [landings]);

  const land = useCallback(
    async (chatSessionId: string, match: FindMatch) => {
      cancelLandingRef.current?.();
      cancelLandingRef.current = undefined;
      const newest = landings.begin();
      const next = { sessionId: chatSessionId, ...match };
      setTarget(next);
      const state = useStore.getState();
      if (state.currentSessionId !== chatSessionId) return;
      const rows = rowsForStoredMessage(state.order, state.messages, match.messageId);
      if (rows.length === 0)
        await loadHistoryAround(chatSessionId, { around: match.messageId }).catch(() => undefined);
      if (!newest() || useStore.getState().currentSessionId !== chatSessionId) return;
      cancelLandingRef.current = afterFrames(1, () => {
        if (!newest() || useStore.getState().currentSessionId !== chatSessionId) return;
        const current = useStore.getState();
        let cached: { range: Range; text: string } | undefined;
        cancelLandingRef.current = landOnChatMatch({
          messageIds: rowsForStoredMessage(current.order, current.messages, match.messageId),
          findRange: (drawn) => {
            if (cached?.range.startContainer.isConnected && cached.range.toString() === cached.text)
              return cached.range;
            const marks = drawn.flatMap((row) => collectFindRanges(row, trimmed));
            const index = activeMarkIndex(match.occurrence, marks.length);
            const range = index === undefined ? undefined : marks[index];
            cached = range === undefined ? undefined : { range, text: range.toString() };
            return range;
          }
        });
      });
    },
    [landings, trimmed]
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      if (current === undefined || total === 0 || sessionId === null) return;
      const next = stepFindIndex(active, total, delta);
      setActive(next);
      const match = current.matches[next];
      if (match) void land(sessionId, match);
    },
    [active, current, sessionId, land, total]
  );
  const stepRef = useLatest(step);

  useElementBinding(
    () => [document.querySelector<HTMLElement>(".board-chat__scroll")],
    (scrollers) => {
      const cancel = () => {
        landings.cancel();
        cancelLandingRef.current?.();
        cancelLandingRef.current = undefined;
      };
      for (const input of LANDING_INTERRUPTS)
        for (const scroller of scrollers)
          scroller.addEventListener(input, cancel, { passive: true });
      return () => {
        cancel();
        for (const input of LANDING_INTERRUPTS)
          for (const scroller of scrollers) scroller.removeEventListener(input, cancel);
      };
    },
    [landings, sessionId, trimmed, shown]
  );

  useSubscription(() => registerChatFindHost(openFind), [openFind]);

  useShortcut("findInChat", (event) => {
    if (hasBlockingOverlay() || useStore.getState().workspace !== null) return false;
    event.preventDefault();
    if (sessionId === null) openChatSearch();
    else openFind({});
    return true;
  });
  useShortcut("findNextInChat", (event) => {
    if (!openRef.current) return false;
    event.preventDefault();
    stepRef.current(1);
    return true;
  });
  useShortcut("findPreviousInChat", (event) => {
    if (!openRef.current) return false;
    event.preventDefault();
    stepRef.current(-1);
    return true;
  });

  useTimeout(
    (signal) => {
      if (sessionId === null) return;
      void findInChatApi(sessionId, trimmed, signal)
        .then((response) => findMatches(response.hits))
        .catch((): FindMatch[] => [])
        .then((matches) => {
          if (signal.aborted) return;
          setFound({ sessionId, query: trimmed, matches });
          const carried =
            landOn === undefined
              ? -1
              : matches.findIndex((match) => match.messageId === landOn.messageId);
          const first = carried >= 0 ? carried : firstFindIndex(matches.length);
          setActive(first ?? 0);
          const match = first === undefined ? undefined : matches[first];
          if (match) void land(sessionId, match);
          else setTarget(undefined);
        });
    },
    shown && trimmed && sessionId !== null ? FIND_DEBOUNCE_MS : null,
    { restartOn: [sessionId, land, trimmed, landOn] }
  );

  const paintQuery = shown ? (current?.query ?? "") : "";
  const chatLane = () =>
    inputRef.current
      ?.closest<HTMLElement>(".board-chat__stage")
      ?.querySelector<HTMLElement>(".board-chat__scroll")
      ?.querySelector(".board-chat__lane");
  const repaintTimer = useRef<Cancel | undefined>(undefined);
  const findDeps = [paintQuery, sessionId, target];
  useElementBinding(
    () => [chatLane()],
    ([lane]) => {
      if (!paintQuery || !lane) {
        clearFindRanges();
        return;
      }
      paintMarks(lane, paintQuery, target);
      return () => {
        repaintTimer.current?.();
        repaintTimer.current = undefined;
      };
    },
    findDeps
  );
  useMutationObserver(
    () => [chatLane()],
    () => {
      if (repaintTimer.current) return;
      repaintTimer.current = after(REPAINT_MS, () => {
        repaintTimer.current = undefined;
        const lane = chatLane();
        if (lane) paintMarks(lane, paintQuery, target);
      });
    },
    { childList: true, subtree: true, characterData: true },
    findDeps,
    { enabled: paintQuery !== "" }
  );

  useOnMount(() => () => clearFindRanges());

  if (!shown) return null;

  return (
    <FindBar
      label="Find in chat"
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        setLandOn(undefined);
      }}
      count={current === undefined ? undefined : { active, total }}
      onStep={step}
      onClose={close}
      inputRef={inputRef}
      returnFocus={() => document.getElementById("message-input")}
      actions={
        <Button
          size="xs"
          variant="ghost"
          title={`Find in all chats (${shortcutLabel("findInAllChats")})`}
          onClick={() => {
            close();
            openChatSearch(trimmed);
          }}
        >
          All chats
        </Button>
      }
    />
  );
}

function paintMarks(lane: Element, query: string, target: Target | undefined): void {
  const ranges = collectFindRanges(lane, query);
  const state = useStore.getState();
  let activeRange: Range | undefined;
  if (target !== undefined && target.sessionId === state.currentSessionId) {
    const rows = rowsForStoredMessage(state.order, state.messages, target.messageId).flatMap(
      (id) => {
        const row = lane.querySelector(`[data-id="${CSS.escape(id)}"]`);
        return row ? [row] : [];
      }
    );
    const marks = ranges.filter((range) => rows.some((row) => row.contains(range.startContainer)));
    const index = activeMarkIndex(target.occurrence, marks.length);
    activeRange = index === undefined ? undefined : marks[index];
  }
  paintFindRanges(ranges, activeRange);
}
