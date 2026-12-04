import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { questionOptions } from "@/api/questions";
import { RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";
import { after, oncePerFrame, type Cancel } from "@/lib/dom/schedule";
import { useMemo, useRef, useState, type RefObject } from "react";
import { sessionById } from "@/stores/session-sets";
import { backoffDelayMs } from "@arden-hq/std/retry";
import { useStore } from "@/stores";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import {
  acknowledgeContinuity,
  refreshSpaceContinuity,
  useSpaceContinuity
} from "@/stores/continuity";
import { useQuestionScopeRecords } from "@/stores/questions";
import type { SpaceContinuityStateResponse } from "@arden-hq/protocol/spaces/continuity";
import {
  continuityLane,
  laneIdentity,
  newLineLabel,
  seenPrefix,
  visibleContinuityKeys,
  type LanePlace,
  type LaneRecord
} from "@/domain/chat/continuity";
import { drawnQuestions } from "@/lib/navigation/chatLanding";
import { useTranscriptTurnPlacement } from "@/features/chat/hooks/useTranscriptTurnPlacement";
import { useHeldApart, useSettledSeenThrough } from "@/features/chat/components/chatQuestionHooks";
import { mutationTouches } from "@/lib/dom/mutationTouches";
import { useEventListener } from "@/lib/react/useEventListener";
import {
  useElementBinding,
  useMutationObserver,
  useResizeObserver
} from "@/lib/react/observeLayout";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { LOAD_PHASE } from "@/lib/data/loadView";

const NONE: readonly LaneRecord[] = [];
const NO_DRAWN: readonly never[] = [];
const ACKNOWLEDGE_DWELL_MS = 1_000;
const MIN_FLUSH_DWELL_MS = 250;
const ACKNOWLEDGE_RETRIES = 3;

export interface MarkerHost {
  readonly kind: "host";
  readonly place: LanePlace;
}
export type NewLineAnchor = LaneRecord | MarkerHost;

export const isHost = (anchor: NewLineAnchor): anchor is MarkerHost =>
  "kind" in anchor && anchor.kind === "host";

export interface ContinuityLane {
  readonly ready: boolean;
  readonly newLineBefore: NewLineAnchor | null;
  readonly newLineLabel: string;
  readonly unseen: readonly LaneRecord[];
  readonly spaceId: string | null;
}

export function useContinuityLane(sessionId: string | null): ContinuityLane {
  const spaceId = useStore((state) => {
    const session = sessionById(state.sessions, sessionId);
    return session && isSpaceConversation(session) ? spaceIdOf(session.space) : null;
  });
  const entry = useSpaceContinuity(spaceId);
  const state = entry?.value ?? null;
  const { order, display, loaded, turns } = useTranscriptTurnPlacement();
  const questions = useQuestionScopeRecords(
    spaceId === null ? null : questionOptions({ space_id: spaceId, state: RUN_QUESTION_STATE.all })
  );
  const settledSeenThrough = useSettledSeenThrough();
  const seenOpen = useHeldApart();
  const drawn = useMemo(() => {
    if (sessionId === null) return NO_DRAWN;
    return drawnQuestions({
      sessionId,
      questions,
      loaded,
      turns,
      settledSeenThrough,
      seenOpen
    });
  }, [sessionId, questions, loaded, turns, settledSeenThrough, seenOpen]);
  const lane = useMemo(
    () =>
      continuityLane(
        order,
        order.map((id) => {
          const row = display.get(id);
          return row === undefined ? null : (row.turnId ?? undefined);
        }),
        state,
        drawn
      ),
    [order, display, state, drawn]
  );
  const rowSignature = useMemo(() => lane.rows.map((row) => row.key).join("\n"), [lane]);
  const firstSignature = useRef<string | null>(null);
  useAsyncWork(() => {
    if (spaceId === null || state === null) return;
    if (firstSignature.current === null) {
      firstSignature.current = rowSignature;
      return;
    }
    if (firstSignature.current !== rowSignature) {
      firstSignature.current = rowSignature;
      void refreshSpaceContinuity(spaceId);
    }
  }, [spaceId, rowSignature, state]);

  const ready =
    spaceId === null ||
    (entry !== null && (entry.phase !== LOAD_PHASE.loading || entry.value !== null));
  const tail = order.at(-1) ?? null;
  const [held, setHeld] = useState<VisitPin>(() => freshPin(sessionId));
  const pin = advancePin(held, sessionId, lane, ready ? state : null, tail);
  if (pin !== held) setHeld(pin);
  return {
    ready,
    newLineBefore: pin.before,
    newLineLabel: pin.label,
    unseen: lane.unseen.length === 0 ? NONE : lane.unseen,
    spaceId
  };
}

interface VisitPin {
  readonly sessionId: string | null;
  readonly identity: string | null;
  readonly place: LanePlace | null;
  readonly before: NewLineAnchor | null;
  readonly label: string;
  readonly settledTail: string | null | undefined;
}

const freshPin = (sessionId: string | null): VisitPin => ({
  sessionId,
  identity: null,
  place: null,
  before: null,
  label: "",
  settledTail: undefined
});

function advancePin(
  pin: VisitPin,
  sessionId: string | null,
  lane: {
    readonly rows: readonly LaneRecord[];
    readonly unseen: readonly LaneRecord[];
    readonly news: readonly LaneRecord[];
  },
  state: SpaceContinuityStateResponse | null,
  tail: string | null
): VisitPin {
  let next = pin.sessionId === sessionId ? pin : freshPin(sessionId);
  if (next.identity !== null) {
    if (lane.unseen.length === 0) {
      if (next.settledTail === undefined) next = { ...next, settledTail: tail };
      else if (next.settledTail !== tail) next = freshPin(sessionId);
    } else if (next.settledTail !== undefined) {
      next = { ...next, settledTail: undefined };
    }
  }
  if (next.identity !== null && next.place !== null) {
    const before = boundaryRow(next.identity, next.place, lane.rows);
    const place = isHost(before) ? next.place : before.place;
    if (!sameAnchor(before, next.before) || place !== next.place) next = { ...next, before, place };
  }
  const first = lane.news[0];
  if (next.identity === null && state !== null && first !== undefined) {
    next = {
      ...next,
      identity: laneIdentity(first),
      place: first.place,
      before: first,
      label: newLineLabel(state),
      settledTail: undefined
    };
  }
  return next;
}

function sameAnchor(left: NewLineAnchor | null, right: NewLineAnchor | null): boolean {
  if (left === right) return true;
  return (
    left !== null && right !== null && isHost(left) && isHost(right) && left.place === right.place
  );
}

function boundaryRow(
  identity: string,
  place: LanePlace,
  rows: readonly LaneRecord[]
): NewLineAnchor {
  return rows.find((row) => laneIdentity(row) === identity) ?? { kind: "host", place };
}

export function useAcknowledgeContinuity(
  lane: ContinuityLane,
  scrollRef: RefObject<HTMLElement | null>,
  placed: boolean,
  dwellMs: number = ACKNOWLEDGE_DWELL_MS
): void {
  const watching = placed && lane.spaceId !== null && lane.unseen.length > 0;
  const watchDeps = [dwellMs, lane.spaceId, lane.unseen, placed, scrollRef];
  const scheduled = useRef<(() => void) | undefined>(undefined);
  const schedule = () => scheduled.current?.();
  useElementBinding(
    scrollRef,
    () => {
      const root = scrollRef.current;
      const spaceId = lane.spaceId;
      if (!root || spaceId === null) return;
      const unseen = lane.unseen;
      const minFlushMs = Math.min(MIN_FLUSH_DWELL_MS, dwellMs);
      let timer: Cancel | undefined;
      let alive = true;
      let armedFor: string | null = null;
      let armedAt = 0;
      let armedPrefix: readonly LaneRecord[] = NONE;
      let retries = 0;
      const clear = () => {
        timer?.();
        timer = undefined;
        armedFor = null;
        armedAt = 0;
        armedPrefix = NONE;
        retries = 0;
      };
      const currentPrefix = (): readonly LaneRecord[] =>
        document.visibilityState === "visible"
          ? seenPrefix(unseen, visibleContinuityKeys(root))
          : NONE;
      const signatureOf = (prefix: readonly LaneRecord[]): string =>
        prefix.map((row) => row.key).join("\n");
      const settle = () => {
        timer = undefined;
        if (!alive) return;
        const prefix = currentPrefix();
        if (prefix.length === 0 || signatureOf(prefix) !== armedFor) {
          clear();
          measure();
          return;
        }
        void acknowledgeContinuity(
          spaceId,
          prefix.map((row) => row.record)
        ).then((ok) => {
          if (!alive || armedFor !== signatureOf(prefix)) return;
          if (ok) {
            clear();
            return;
          }
          if (retries >= ACKNOWLEDGE_RETRIES) {
            clear();
            return;
          }
          retries += 1;
          timer = after(
            backoffDelayMs({ initialMs: dwellMs, maxMs: Infinity }, retries + 1),
            settle
          );
        });
      };
      const measure = () => {
        if (!alive) return;
        const prefix = currentPrefix();
        if (prefix.length === 0) {
          clear();
          return;
        }
        const signature = signatureOf(prefix);
        if (signature === armedFor) return;
        clear();
        armedFor = signature;
        armedAt = Date.now();
        armedPrefix = prefix;
        timer = after(dwellMs, settle);
      };
      const frame = oncePerFrame(measure);
      scheduled.current = frame.request;
      measure();
      const onScroll = () => scheduled.current?.();
      root.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        if (
          timer !== undefined &&
          armedFor !== null &&
          armedPrefix.length > 0 &&
          Date.now() - armedAt >= minFlushMs
        ) {
          void acknowledgeContinuity(
            spaceId,
            armedPrefix.map((row) => row.record)
          );
        }
        root.removeEventListener("scroll", onScroll);
        alive = false;
        scheduled.current = undefined;
        frame.cancel();
        timer?.();
      };
    },
    watchDeps,
    { enabled: watching }
  );
  useEventListener(window, "resize", schedule, { enabled: watching });
  useEventListener(document, "visibilitychange", schedule, { enabled: watching });
  useResizeObserver(
    () => [scrollRef.current, scrollRef.current?.firstElementChild],
    schedule,
    watchDeps,
    { enabled: watching }
  );
  useMutationObserver(
    scrollRef,
    (records) => {
      if (
        records.some((record) => record.type === "attributes") ||
        mutationTouches(records, "[data-continuity-record]")
      )
        schedule();
    },
    {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-continuity-record"]
    },
    watchDeps,
    { enabled: watching }
  );
}
