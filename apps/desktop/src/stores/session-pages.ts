import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { SessionListCursor, SessionListOptions } from "@arden-hq/protocol/sessions";
import { listSessionsPageApi, type SessionPage } from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { getState, useStore } from "@/stores";
import { isPrimarySessionSuppressed } from "@/stores/suppressed-sessions";
import { userErrorText } from "@/lib/format/userErrorText";

export type SessionPageKey = "recent" | "inbox" | `space:${string}`;
type PageStatus = { kind: "idle" | "loading" | "ready" } | { kind: "error"; message: string };
export interface SessionPageSnapshot {
  readonly status: PageStatus;
  readonly loaded: boolean;
  readonly cursor: SessionListCursor | null;
}
interface Entry {
  snapshot: SessionPageSnapshot;
  readonly listeners: Set<() => void>;
  request: Promise<void> | undefined;
}

class SessionPages {
  private readonly entries = new Map<SessionPageKey, Entry>();
  constructor(
    private readonly fetchPage: (options: SessionListOptions) => Promise<SessionPage>,
    private readonly publish: (rows: SessionListItem[], baseline: SessionListItem[]) => void,
    private readonly readRows: () => SessionListItem[]
  ) {}

  private entry(key: SessionPageKey): Entry {
    const existing = this.entries.get(key);
    if (existing) return existing;
    const entry: Entry = {
      snapshot: { status: { kind: "idle" }, loaded: false, cursor: null },
      listeners: new Set(),
      request: undefined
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

  load(key: SessionPageKey, mode: "next" | "refresh" = "next"): Promise<void> {
    const entry = this.entry(key);
    if (entry.request) return entry.request;
    const before = entry.snapshot;
    if (mode === "next" && before.loaded && before.cursor === null) return Promise.resolve();
    const baseline = this.readRows();
    const cursor = mode === "next" ? before.cursor : null;
    const options: SessionListOptions = {
      scope: "primary",
      limit: 64,
      sort: "activity",
      ...(key === "inbox" ? { inbox: true } : {}),
      ...(key.startsWith("space:") ? { spaceId: key.slice(5) } : {}),
      ...(cursor ? { cursor } : {})
    };
    entry.snapshot = { ...before, status: { kind: "loading" } };
    const notify = () => {
      for (const listener of entry.listeners) listener();
    };
    entry.request = this.fetchPage(options)
      .then((page) => {
        if (
          cursor &&
          page.nextCursor?.at === cursor.at &&
          page.nextCursor.session_id === cursor.session_id
        ) {
          throw new Error("Session page did not advance");
        }
        this.publish(page.sessions, baseline);
        return {
          loaded: true,
          status: { kind: "ready" },
          cursor: mode === "refresh" && before.loaded ? before.cursor : page.nextCursor
        } satisfies SessionPageSnapshot;
      })
      .catch((error: unknown) => {
        return {
          ...before,
          status: { kind: "error", message: userErrorText(error) }
        } satisfies SessionPageSnapshot;
      })
      .then((snapshot) => {
        entry.request = undefined;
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
  useEffect(() => {
    if (!connected || page.status.kind === "loading" || page.status.kind === "error") return;
    if (!page.loaded || (page.cursor && remaining <= 10)) void sessionPages.load(key);
  }, [connected, key, page, remaining]);
  return page;
}

export function useSessionPageOnOpen(key: SessionPageKey | undefined, open: boolean): void {
  const connected = useStore((state) => state.connected);
  useEffect(() => {
    if (key && open && connected && sessionPages.snapshot(key).status.kind === "error") {
      void sessionPages.load(key, "refresh");
    }
  }, [connected, key, open]);
}
