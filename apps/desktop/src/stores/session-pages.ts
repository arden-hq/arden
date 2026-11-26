import { useCallback, useSyncExternalStore } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { SESSION_LIST_FILTER, type SessionListCursor } from "@arden-hq/protocol/sessions";
import {
  listSessionsPageApi,
  nextCursorOf,
  type SessionPage,
  type SessionQuery
} from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { getState, useStore } from "@/stores";
import { isPrimarySessionSuppressed } from "@/stores/suppressed-sessions";
import { userErrorText } from "@/lib/format/userErrorText";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type SessionPageKey = "recent" | `space:${string}`;
type PageStatus = { kind: "idle" | "loading" | "ready" } | { kind: "error"; message: string };

export interface SessionPageSnapshot {
  readonly status: PageStatus;
  readonly loaded: boolean;
  readonly cursor: SessionListCursor | null;
}
interface Entry {
  snapshot: SessionPageSnapshot;
  readonly listeners: Set<() => void>;
  request: Promise<void> | null;
}

const MODE = { next: "next", refresh: "refresh" } as const;
type Mode = (typeof MODE)[keyof typeof MODE];

class SessionPages {
  private readonly entries = new Map<SessionPageKey, Entry>();
  constructor(
    private readonly fetchPage: (options: SessionQuery) => Promise<SessionPage>,
    private readonly publish: (rows: SessionListItem[], baseline: SessionListItem[]) => void,
    private readonly readRows: () => SessionListItem[]
  ) {}

  private entry(key: SessionPageKey): Entry {
    const existing = this.entries.get(key);
    if (existing) return existing;
    const entry: Entry = {
      snapshot: { status: { kind: "idle" }, loaded: false, cursor: null },
      listeners: new Set(),
      request: null
    };
    this.entries.set(key, entry);
    return entry;
  }

  snapshot(key: SessionPageKey): SessionPageSnapshot {
    return this.entry(key).snapshot;
  }
  subscribe(key: SessionPageKey, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  load(key: SessionPageKey, mode: Mode = "next"): Promise<void> {
    const entry = this.entry(key);
    if (entry.request) return entry.request;
    const before = entry.snapshot;
    if (mode === MODE.next && before.loaded && before.cursor === null) return Promise.resolve();
    const baseline = this.readRows();
    const cursor = mode === MODE.next ? before.cursor : null;
    const options: SessionQuery = {
      scope: "primary",
      limit: 64,
      sort: "activity",
      ...(key.startsWith("space:")
        ? { filter: { kind: SESSION_LIST_FILTER.space, space_id: key.slice(5) } }
        : {}),
      ...(cursor ? { cursor } : {})
    };
    entry.snapshot = { ...before, status: { kind: "loading" } };
    const notify = () => {
      for (const listener of entry.listeners) listener();
    };
    entry.request = this.fetchPage(options)
      .then((page) => {
        const next = nextCursorOf(page.next);
        if (cursor && next?.at === cursor.at && next.session_id === cursor.session_id) {
          throw new Error("Session page did not advance");
        }
        this.publish(page.sessions, baseline);
        return {
          loaded: true,
          status: { kind: "ready" },
          cursor: mode === MODE.refresh && before.loaded ? before.cursor : next
        } satisfies SessionPageSnapshot;
      })
      .catch((error: unknown) => {
        return {
          ...before,
          status: { kind: "error", message: userErrorText(error) }
        } satisfies SessionPageSnapshot;
      })
      .then((snapshot) => {
        entry.request = null;
        entry.snapshot = snapshot;
        notify();
      });
    notify();
    return entry.request;
  }

  async refreshObserved(): Promise<void> {
    await Promise.all(
      [...this.entries]
        .filter(([, entry]) => entry.listeners.size > 0)
        .map(([key]) => this.load(key, "refresh"))
    );
  }
}

export const sessionPages = new SessionPages(
  listSessionsPageApi,
  (rows, baseline) => {
    const previous = new Map(baseline.map((row) => [row.session_id, row]));
    const current = getState().sessions;
    const local = current.filter((row) => previous.get(row.session_id) !== row);
    const merged = new Map([...current, ...rows, ...local].map((row) => [row.session_id, row]));
    getState().setSessions(
      [...merged.values()]
        .filter((row) => !isPrimarySessionSuppressed(row.session_id))
        .sort(
          (a, b) =>
            b.last_activity.localeCompare(a.last_activity) ||
            b.session_id.localeCompare(a.session_id)
        )
    );
  },
  () => getState().sessions
);

export function useSessionPage(key: SessionPageKey, remaining: number): SessionPageSnapshot {
  const connected = useStore((state) => state.connected);
  const subscribe = useCallback(
    (listener: () => void) => sessionPages.subscribe(key, listener),
    [key]
  );
  const read = useCallback(() => sessionPages.snapshot(key), [key]);
  const page = useSyncExternalStore(subscribe, read);
  useAsyncWork(() => {
    if (
      !connected ||
      page.status.kind === LOAD_PHASE.loading ||
      page.status.kind === LOAD_PHASE.error
    )
      return;
    if (!page.loaded || (page.cursor && remaining <= 10)) void sessionPages.load(key);
  }, [connected, key, page, remaining]);
  return page;
}

export function useSessionPageOnOpen(key: SessionPageKey | undefined, open: boolean): void {
  const connected = useStore((state) => state.connected);
  useAsyncWork(() => {
    if (key && open && connected && sessionPages.snapshot(key).status.kind === LOAD_PHASE.error) {
      void sessionPages.load(key, "refresh");
    }
  }, [connected, key, open]);
}
