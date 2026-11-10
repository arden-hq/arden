import { useCallback, useEffect, useRef, useState } from "react";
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

const FIND_DEBOUNCE_MS = 150;
const REPAINT_MS = 100;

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
export function ChatFindBar({ sessionId }: { sessionId: string | null }) {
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

  const openRef = useRef(shown);
  const openFind = useCallback(({ query: typed, messageId }: FindOpening) => {
    setOpen(true);
    setLandOn(messageId === undefined ? undefined : { messageId });
    if (typed !== undefined) setQuery(typed);
    requestAnimationFrame(() => inputRef.current?.select());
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
      const frame = requestAnimationFrame(() => {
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
      cancelLandingRef.current = () => cancelAnimationFrame(frame);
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
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
    openRef.current = shown;
  });

  useEffect(
    () => () => {
      landings.cancel();
      cancelLandingRef.current?.();
      cancelLandingRef.current = undefined;
    },
    [landings, trimmed, shown]
  );

  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>(".board-chat__scroll");
    const cancel = () => {
      landings.cancel();
      cancelLandingRef.current?.();
      cancelLandingRef.current = undefined;
    };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const input of inputs) scroller?.addEventListener(input, cancel, { passive: true });
    return () => {
      cancel();
      for (const input of inputs) scroller?.removeEventListener(input, cancel);
    };
  }, [landings, sessionId]);

  useEffect(() => registerChatFindHost(openFind), [openFind]);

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

  useEffect(() => {
    if (!shown || !trimmed || sessionId === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void findInChatApi(sessionId, trimmed, controller.signal)
        .then((response) => findMatches(response.hits))
        .catch((): FindMatch[] => [])
        .then((matches) => {
          if (controller.signal.aborted) return;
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
    }, FIND_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [sessionId, land, shown, trimmed, landOn]);

  const paintQuery = shown ? (current?.query ?? "") : "";
  useEffect(() => {
    if (!paintQuery) {
      clearFindRanges();
      return;
    }
    const stage = inputRef.current?.closest<HTMLElement>(".board-chat__stage");
    const scroller = stage?.querySelector<HTMLElement>(".board-chat__scroll");
    const lane = scroller?.querySelector(".board-chat__lane");
    if (!scroller || !lane) {
      clearFindRanges();
      return;
    }
    const paint = () => {
      const ranges = collectFindRanges(lane, paintQuery);
      const state = useStore.getState();
      let activeRange: Range | undefined;
      if (target !== undefined && target.sessionId === state.currentSessionId) {
        const rows = rowsForStoredMessage(state.order, state.messages, target.messageId).flatMap(
          (id) => {
            const row = lane.querySelector(`[data-id="${CSS.escape(id)}"]`);
            return row ? [row] : [];
          }
        );
        const marks = ranges.filter((range) =>
          rows.some((row) => row.contains(range.startContainer))
        );
        const index = activeMarkIndex(target.occurrence, marks.length);
        activeRange = index === undefined ? undefined : marks[index];
      }
      paintFindRanges(ranges, activeRange);
    };
    let timer = 0;
    const schedule = () => {
      if (!timer) timer = window.setTimeout(run, REPAINT_MS);
    };
    const run = () => {
      timer = 0;
      paint();
    };
    run();
    const observer = new MutationObserver(schedule);
    observer.observe(lane, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [paintQuery, sessionId, target]);

  useEffect(() => () => clearFindRanges(), []);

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
