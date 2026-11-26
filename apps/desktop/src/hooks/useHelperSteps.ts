import { useCallback, useMemo, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { getChatHistoryApi } from "@/api/chat";
import { loadTurnWorkPage } from "@/actions/turnWork";
import { isPeekStep } from "@/domain/work/workPeek";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemsOf } from "@/stores/activity-item";
import type { ActivityItem } from "@/stores/activity-types";

// Enough messages to include the child's newest message; only its turn id is read from them.
const NEWEST_TURN_LOOKUP = 20;

interface Loaded {
  readonly childSessionId: string;
  readonly kind: "loading" | "ready" | "failed";
  readonly turnId: string | null;
  /** The newest page of the turn's work, oldest first; a push reloads it. */
  readonly newest: readonly ActivityItem[];
  /** Pages the person asked for with `loadEarlier`, oldest first. */
  readonly earlier: readonly ActivityItem[];
  /** Cursor for the next earlier page; null when the turn has no earlier work. */
  readonly cursor: string | null;
}

/** A helper's steps for its newest turn, read from saved history. It starts no session stream,
 *  so a helper nobody looks at costs nothing. The screen changes `refreshKey` when a push says
 *  the helper moved. */
export function useHelperSteps({
  childSessionId,
  refreshKey
}: {
  readonly childSessionId: string | null;
  readonly refreshKey: string;
}): {
  readonly kind: "loading" | "ready" | "failed";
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
                cursor: page.page.has_more_before ? (page.page.before ?? null) : null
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
  const turnId = history.active_work_tail?.turn_id ?? newestTurnId(history.messages);
  if (turnId === undefined) return { turnId: null, items: [], cursor: null };
  const page = await loadTurnWorkPage({ sessionId: childSessionId, turnId });
  return {
    turnId,
    items: page.items.flatMap(activityItemsOf),
    cursor: page.page.has_more_before ? (page.page.before ?? null) : null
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

/** A reload replaces the newest page. Earlier pages the person loaded stay only when the new
 *  page overlaps the old one: then nothing sits between them. Otherwise the turn grew past a
 *  page (or it is a new turn), and keeping them would leave a hidden gap. */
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
