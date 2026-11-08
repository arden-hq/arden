import { useCallback, useEffect, useRef, useState } from "react";
import { landOnChatMatch } from "@/lib/navigation/chatLanding";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import type { ChatSearchHit } from "@arden-hq/protocol/sessions";
import { chatName } from "@arden-hq/protocol/views";
import { useStore } from "@/stores";
import { findInChatApi, searchChatsApi } from "@/api/sessions";
import { loadHistoryAround } from "@/actions/sessions";
import { navigateToSession } from "@/actions/navigation";
import { FindBar } from "@/components/ui/FindBar";
import { PickerRow } from "@/components/ui/PickerRow";
import { clearFindRanges, collectFindRanges, paintFindRanges } from "@/lib/dom/findHighlights";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useScrollFade } from "@/components/ui/scrollFade";
import {
  ALL_CHATS_MIN_CHARS,
  activeMarkIndex,
  findMatches,
  firstFindIndex,
  landingTurns,
  rowsForStoredMessage,
  snippetSegments,
  stepFindIndex,
  type FindMatch,
  type FindScope
} from "@/features/chat/lib/chatFind";
import {
  carryChatFind,
  registerChatFindHost,
  type FindOpening
} from "@/features/chat/lib/chatFindRequest";

const FIND_DEBOUNCE_MS = 150;
const REPAINT_MS = 100;

type Found =
  | {
      readonly kind: "chat";
      readonly sessionId: string;
      readonly query: string;
      readonly matches: readonly FindMatch[];
    }
  | {
      readonly kind: "all";
      readonly query: string;
      readonly hits: readonly ChatSearchHit[];
      readonly failed?: boolean;
    };

interface Target {
  readonly sessionId: string;
  readonly messageId: string;
  readonly occurrence: number;
}

export function ChatFindBar({ sessionId }: { sessionId: string | null }) {
  const [scope, setScope] = useState<FindScope | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | undefined>(undefined);
  const [active, setActive] = useState(0);
  const [listFolded, setListFolded] = useState(false);
  const [target, setTarget] = useState<Target | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  const cancelLandingRef = useRef<(() => void) | undefined>(undefined);
  const [landings] = useState(landingTurns);
  const shownScope: FindScope | null = scope === "chat" && sessionId === null ? "all" : scope;
  const trimmed = query.trim();
  const findSessionId = shownScope === "chat" ? sessionId : null;
  const current =
    found !== undefined &&
    found.query === trimmed &&
    found.kind === shownScope &&
    (found.kind === "all" || found.sessionId === findSessionId)
      ? found
      : undefined;
  const hits = current?.kind === "all" ? current.hits : [];
  useScrollFade(resultsRef, hits.length > 0 && !listFolded);
  const searchFailed = current?.kind === "all" && current.failed === true;
  const total = current?.kind === "chat" ? current.matches.length : hits.length;

  const carriedRef = useRef<number | undefined>(undefined);

  const openRef = useRef(shownScope !== null);
  const openFind = useCallback(({ scope: next, query: typed, opened }: FindOpening) => {
    setScope(next);
    setListFolded(opened !== undefined);
    carriedRef.current = opened;
    if (typed !== undefined) setQuery(typed);
    requestAnimationFrame(() => inputRef.current?.select());
  }, []);

  const close = useCallback(() => {
    setScope(null);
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

  const openHit = useCallback(
    (hit: ChatSearchHit, index: number) => {
      const match = { messageId: hit.message_id, occurrence: 0 };
      setListFolded(true);
      if (hit.session_id === useStore.getState().currentSessionId) {
        void land(hit.session_id, match);
        return;
      }
      landings.cancel();
      cancelLandingRef.current?.();
      const next = { sessionId: hit.session_id, ...match };
      setTarget(next);
      const opened = navigateToSession(hit.session_id, {
        around: hit.message_id,
        focusMessageId: hit.message_id
      });
      carryChatFind({ scope: "all", query, opened: index }, opened);
    },
    [land, landings, query]
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      if (current === undefined || total === 0) return;
      const next = stepFindIndex(active, total, delta);
      setActive(next);
      if (current.kind === "chat") {
        const match = current.matches[next];
        if (match && findSessionId !== null) void land(findSessionId, match);
      } else {
        const hit = current.hits[next];
        if (hit) openHit(hit, next);
      }
    },
    [active, current, findSessionId, land, openHit, total]
  );
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
    openRef.current = shownScope !== null;
  });

  useEffect(
    () => () => {
      landings.cancel();
      cancelLandingRef.current?.();
      cancelLandingRef.current = undefined;
    },
    [landings, trimmed, shownScope]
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
    openFind({ scope: "chat" });
    return true;
  });
  useShortcut("findInAllChats", (event) => {
    if (hasBlockingOverlay() || useStore.getState().workspace !== null) return false;
    event.preventDefault();
    openFind({ scope: "all" });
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
    if (shownScope === null || !trimmed) return;
    const allChats = !(shownScope === "chat" && findSessionId !== null);
    if (allChats && trimmed.length < ALL_CHATS_MIN_CHARS) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const request: Promise<Found> =
        shownScope === "chat" && findSessionId !== null
          ? findInChatApi(findSessionId, trimmed, controller.signal).then((response) => ({
              kind: "chat",
              sessionId: findSessionId,
              query: trimmed,
              matches: findMatches(response.hits)
            }))
          : searchChatsApi(trimmed, controller.signal).then((response) => ({
              kind: "all",
              query: trimmed,
              hits: response.hits
            }));
      void request
        .catch((): Found =>
          shownScope === "chat" && findSessionId !== null
            ? { kind: "chat", sessionId: findSessionId, query: trimmed, matches: [] }
            : { kind: "all", query: trimmed, hits: [], failed: true }
        )
        .then((next) => {
          if (controller.signal.aborted) return;
          setFound(next);
          if (next.kind === "all") {
            const carried = carriedRef.current;
            carriedRef.current = undefined;
            setActive(
              carried !== undefined && carried >= 0 && carried < next.hits.length ? carried : 0
            );
            const hit = carried === undefined ? undefined : next.hits[carried];
            if (hit?.session_id === useStore.getState().currentSessionId)
              void land(hit.session_id, { messageId: hit.message_id, occurrence: 0 });
            return;
          }
          const first = firstFindIndex(next.matches.length);
          setActive(first ?? 0);
          const match = first === undefined ? undefined : next.matches[first];
          if (match && findSessionId !== null) void land(findSessionId, match);
          else setTarget(undefined);
        });
    }, FIND_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [findSessionId, land, shownScope, trimmed]);

  const paintQuery = shownScope === null ? "" : (current?.query ?? "");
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

  useEffect(() => {
    resultsRef.current
      ?.querySelector<HTMLElement>(`[data-hit-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, current]);

  if (shownScope === null) return null;

  return (
    <FindBar
      label={shownScope === "chat" ? "Find in chat" : "Find in all chats"}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        setListFolded(false);
      }}
      count={current === undefined ? undefined : { active, total }}
      onStep={step}
      onClose={close}
      inputRef={inputRef}
      returnFocus={() => document.getElementById("message-input")}
      onKeyDown={(event) => {
        if (shownScope !== "all" || hits.length === 0) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (listFolded) setListFolded(false);
          else setActive(stepFindIndex(active, hits.length, event.key === "ArrowDown" ? 1 : -1));
          return true;
        }
        if (event.key === "Enter" && !event.shiftKey && !listFolded) {
          event.preventDefault();
          const hit = hits[active];
          if (hit) openHit(hit, active);
          return true;
        }
        return false;
      }}
    >
      {searchFailed && <p className="find-bar__note">Search failed. Try again.</p>}
      {hits.length > 0 && !listFolded && (
        <div className="find-bar__results scroll-frame">
          <ul
            ref={resultsRef}
            className="find-bar__results-list scroll-frame__body"
            aria-label="Matches in all chats"
          >
            {hits.map((hit, index) => (
              <li key={`${hit.session_id}:${hit.message_id}`} data-hit-index={index}>
                <PickerRow
                  active={index === active}
                  className="find-bar__result"
                  onMouseMove={() => setActive(index)}
                  onClick={() => {
                    setActive(index);
                    openHit(hit, index);
                  }}
                >
                  <span className="find-bar__result-chat">
                    {chatName({ name: hit.session_name })}
                  </span>
                  <span className="find-bar__result-text">
                    {snippetSegments(hit.snippet, hit.ranges).map((segment, at) =>
                      segment.match ? (
                        <mark key={at} className="find-bar__match">
                          {segment.text}
                        </mark>
                      ) : (
                        segment.text
                      )
                    )}
                  </span>
                </PickerRow>
              </li>
            ))}
          </ul>
        </div>
      )}
    </FindBar>
  );
}
