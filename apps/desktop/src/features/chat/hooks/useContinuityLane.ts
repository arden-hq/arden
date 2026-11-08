import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { sessionById } from "@/stores/session-sets";
import { backoffDelayMs } from "@arden-hq/std/retry";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import {
  acknowledgeContinuity,
  refreshSpaceContinuity,
  useSpaceContinuity
} from "@/stores/continuity";
import { useQuestionScopeRecords, useQuestionStore } from "@/stores/questions";
import type { SpaceContinuityStateResponse } from "@arden-hq/protocol/spaces/continuity";
import {
  continuityLane,
  laneEnvelope,
  laneTurnId,
  laneIdentity,
  newLineLabel,
  seenPrefix,
  visibleContinuityKeys,
  type LanePlace,
  type LaneRecord
} from "@/domain/chat/continuity";
import { drawnQuestions, loadedTurns } from "@/lib/navigation/chatLanding";
import { turnStarts } from "@/domain/chat/proposalPlacement";
import { useHeldApart, useSettledSeenThrough } from "@/features/chat/components/chatQuestionHooks";
import { mutationTouches } from "@/lib/dom/mutationTouches";

const NONE: readonly LaneRecord[] = [];
const NO_DRAWN: readonly never[] = [];
const ACKNOWLEDGE_DWELL_MS = 1_000;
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
    return session && isSpaceConversation(session) ? (session.space_id ?? null) : null;
  });
  const entry = useSpaceContinuity(spaceId);
  const state = entry?.value ?? null;
  const turnIds = useStore(useShallow((s) => s.order.map((id) => laneTurnId(s.messages.get(id)))));
  const envelopes = useStore(
    useShallow((s) => s.order.map((id) => laneEnvelope(s.messages.get(id))))
  );
  const questions = useQuestionScopeRecords(
    spaceId === null ? null : { space_id: spaceId, state: "all" }
  );
  const order = useStore((s) => s.order);
  const settledSeenThrough = useSettledSeenThrough();
  const seenOpen = useHeldApart();
  const drawTurnIds = useStore(useShallow((s) => s.order.map((id) => s.messages.get(id)?.turnId)));
  const drawStartedAts = useStore(
    useShallow((s) => s.order.map((id) => s.messages.get(id)?.turn?.startedAt))
  );
  const drawn = useMemo(() => {
    if (sessionId === null) return NO_DRAWN;
    const messages = new Map(order.map((id, index) => [id, { turnId: drawTurnIds[index] }]));
    const loaded = loadedTurns(order, messages);
    const turns = turnStarts(
      order.map((_, index) => ({ turnId: drawTurnIds[index], at: drawStartedAts[index] }))
    );
    return drawnQuestions({
      sessionId,
      questions,
      loaded,
      turns,
      settledSeenThrough,
      seenOpen
    });
  }, [sessionId, questions, order, drawTurnIds, drawStartedAts, settledSeenThrough, seenOpen]);
  const ownFocusOutcomes = useQuestionStore((state) => state.ownFocusOutcomes);
  const lane = useMemo(
    () => continuityLane(order, turnIds, envelopes, state, drawn, ownFocusOutcomes),
    [order, turnIds, envelopes, state, drawn, ownFocusOutcomes]
  );
  const rowSignature = lane.rows.map((row) => row.key).join("\n");
  const firstSignature = useRef<string | null>(null);
  useEffect(() => {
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

  const [held, setHeld] = useState<VisitPin>(() => freshPin(sessionId));
  const pin = advancePin(held, sessionId, lane, state);
  if (pin !== held) setHeld(pin);
  return {
    ready: spaceId === null || (entry !== null && entry.phase !== "loading"),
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
}

const freshPin = (sessionId: string | null): VisitPin => ({
  sessionId,
  identity: null,
  place: null,
  before: null,
  label: ""
});

function advancePin(
  pin: VisitPin,
  sessionId: string | null,
  lane: { readonly rows: readonly LaneRecord[]; readonly news: readonly LaneRecord[] },
  state: SpaceContinuityStateResponse | null
): VisitPin {
  let next = pin.sessionId === sessionId ? pin : freshPin(sessionId);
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
      label: newLineLabel(state)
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
  useEffect(() => {
    if (!placed || lane.spaceId === null || lane.unseen.length === 0) return;
    const root = scrollRef.current;
    if (!root) return;
    const spaceId = lane.spaceId;
    const unseen = lane.unseen;
    let timer = 0;
    let frame = 0;
    let alive = true;
    let armedFor: string | null = null;
    let retries = 0;
    const clear = () => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
      armedFor = null;
      retries = 0;
    };
    const currentPrefix = (): readonly LaneRecord[] =>
      document.visibilityState === "visible"
        ? seenPrefix(unseen, visibleContinuityKeys(root))
        : NONE;
    const signatureOf = (prefix: readonly LaneRecord[]): string =>
      prefix.map((row) => row.key).join("\n");
    const settle = () => {
      timer = 0;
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
        timer = window.setTimeout(
          settle,
          backoffDelayMs({ initialMs: dwellMs, maxMs: Infinity }, retries + 1)
        );
      });
    };
    const measure = () => {
      frame = 0;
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
      timer = window.setTimeout(settle, dwellMs);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    root.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    const rows = new MutationObserver((records) => {
      if (mutationTouches(records, "[data-continuity-record]")) schedule();
    });
    rows.observe(root, { childList: true, subtree: true });
    return () => {
      alive = false;
      root.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", schedule);
      rows.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (timer) window.clearTimeout(timer);
    };
  }, [dwellMs, lane.spaceId, lane.unseen, placed, scrollRef]);
}
