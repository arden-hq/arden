import { ACTIVE_WORK } from "@arden-hq/protocol/chat";
import { pageBefore } from "@/api/chat";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { getChatHistoryApi } from "@/api/chat";
import { loadTurnWorkPage } from "@/actions/turnWork";
import { isPeekStep } from "@/domain/work/workPeek";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemsOf } from "@/stores/activity-item";
import type { ActivityItem } from "@/stores/activity-types";
import { LOAD_PHASE } from "@/lib/data/loadView";

const NEWEST_TURN_LOOKUP = 20;

interface Loaded {
  readonly childSessionId: string;
  readonly kind: "loading" | "ready" | "failed";
  readonly turnId: string | null;
  readonly newest: readonly ActivityItem[];
  readonly earlier: readonly ActivityItem[];
  readonly cursor: string | null;
}

export function useHelperSteps({
  childSessionId,
  refreshKey
}: {
  readonly childSessionId: string | null;
  readonly refreshKey: string;
}): {
  readonly kind: UseHelperStepsKind;
  readonly turnId: string | null;
  readonly steps: readonly ActivityItem[];
  readonly hasEarlier: boolean;
  readonly loadEarlier: () => void;
  readonly retry: () => void;
} {
  const [held, setHeld] = useState<Loaded | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const current = held?.childSessionId === childSessionId ? held : undefined;

  useAsyncWork(
    (signal) => {
      if (childSessionId === null) return;
      return readNewest(childSessionId).then(
        (read) => {
          if (signal.aborted) return;
          setHeld((previous) => withNewest(previous, childSessionId, read));
        },
        () => {
          if (signal.aborted) return;
          setHeld((previous) => ({
            ...(previous?.childSessionId === childSessionId ? previous : empty(childSessionId)),
            kind: "failed"
          }));
        }
      );
    },
    [childSessionId, refreshKey, attempt]
  );

  const turnId = current?.turnId ?? null;
  const cursor = current?.cursor ?? null;
  const loadEarlier = useCallback(() => {
    if (childSessionId === null || turnId === null || cursor === null) return;
    void loadTurnWorkPage({ sessionId: childSessionId, turnId, before: cursor }).then(
      (page) => {
        setHeld((previous) =>
          previous?.childSessionId === childSessionId && previous.cursor === cursor
            ? {
                ...previous,
                kind: "ready",
                earlier: [...page.items.flatMap(activityItemsOf), ...previous.earlier],
                cursor: page.page.has_more_before ? pageBefore(page.page) : null
              }
            : previous
        );
      },
      () => {
        setHeld((previous) =>
          previous?.childSessionId === childSessionId ? { ...previous, kind: "failed" } : previous
        );
      }
    );
  }, [childSessionId, turnId, cursor]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const steps = useMemo(
    () =>
      current === undefined
        ? []
        : distinct([...current.earlier, ...current.newest]).filter((item) =>
            isPeekStep(item, toolDisplay)
          ),
    [current]
  );
  return {
    kind: childSessionId === null ? "ready" : (current?.kind ?? "loading"),
    turnId,
    steps,
    hasEarlier: cursor !== null,
    loadEarlier,
    retry
  };
}

type UseHelperStepsKind =
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.failed;

export interface HelperRead {
  readonly childSessionId: string;
  readonly refreshKey: string;
}

export function useHelpersSteps(helpers: readonly HelperRead[]): readonly ActivityItem[] {
  const [held, setHeld] = useState<ReadonlyMap<string, readonly ActivityItem[]>>(() => new Map());
  const asked = useRef(new Map<string, string>());
  useAsyncWork(() => {
    for (const { childSessionId, refreshKey } of helpers) {
      if (asked.current.get(childSessionId) === refreshKey) continue;
      asked.current.set(childSessionId, refreshKey);
      void readNewest(childSessionId).then(
        (read) => {
          if (asked.current.get(childSessionId) !== refreshKey) return;
          setHeld((previous) => new Map(previous).set(childSessionId, read.items));
        },
        () => {
          if (asked.current.get(childSessionId) === refreshKey)
            asked.current.delete(childSessionId);
        }
      );
    }
  }, [helpers]);
  return helpers.flatMap((helper) =>
    (held.get(helper.childSessionId) ?? []).filter((item) => isPeekStep(item, toolDisplay))
  );
}

function empty(childSessionId: string): Loaded {
  return { childSessionId, kind: "loading", turnId: null, newest: [], earlier: [], cursor: null };
}

async function readNewest(childSessionId: string): Promise<{
  readonly turnId: string | null;
  readonly items: readonly ActivityItem[];
  readonly cursor: string | null;
}> {
  const history = await getChatHistoryApi({ sessionId: childSessionId, limit: NEWEST_TURN_LOOKUP });
  const turnId =
    (history.active_work_tail.kind === ACTIVE_WORK.running
      ? history.active_work_tail.work.turn_id
      : undefined) ?? newestTurnId(history.messages);
  if (turnId === undefined) return { turnId: null, items: [], cursor: null };
  const page = await loadTurnWorkPage({ sessionId: childSessionId, turnId });
  return {
    turnId,
    items: page.items.flatMap(activityItemsOf),
    cursor: page.page.has_more_before ? pageBefore(page.page) : null
  };
}

function newestTurnId(
  messages: ReadonlyArray<{ readonly turn_id: string; readonly seq?: number }>
): string | undefined {
  let newest: { readonly turn_id: string; readonly seq: number } | undefined;
  messages.forEach((message, index) => {
    const seq = message.seq ?? index;
    if (newest === undefined || seq >= newest.seq) newest = { turn_id: message.turn_id, seq };
  });
  return newest?.turn_id;
}

function withNewest(
  previous: Loaded | undefined,
  childSessionId: string,
  read: Awaited<ReturnType<typeof readNewest>>
): Loaded {
  const before = previous?.childSessionId === childSessionId ? previous : undefined;
  const known = new Set(before?.newest.map((item) => item.id));
  const joined =
    before !== undefined &&
    before.turnId === read.turnId &&
    read.items.some((item) => known.has(item.id));
  return {
    childSessionId,
    kind: "ready",
    turnId: read.turnId,
    newest: read.items,
    earlier: joined ? before.earlier : [],
    cursor: joined && before.earlier.length > 0 ? before.cursor : read.cursor
  };
}

function distinct(items: readonly ActivityItem[]): ActivityItem[] {
  const byId = new Map<string, ActivityItem>();
  for (const item of items) byId.set(item.id, item);
  return [...byId.values()];
}
