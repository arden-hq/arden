import { previewLine } from "@arden-hq/protocol/chat";
import {
  isActiveRunStatus,
  runDecoders,
  runRoutes,
  type RunProgress
} from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";

export type RunProgressState =
  | { readonly kind: "loading" }
  | { readonly kind: "fresh"; readonly value: RunProgress }
  | { readonly kind: "stale"; readonly value: RunProgress | undefined };

interface Entry {
  state: RunProgressState;
  // Each subscriber's own check interval; the entry polls at the shortest one.
  readonly listeners: Map<() => void, number>;
  controller: AbortController | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  dueAt: number | undefined;
  dirty: boolean;
}

export function createRunProgressStore({
  read,
  visible = () => true,
  intervalMs = 5_000
}: {
  readonly read: (runId: string, signal: AbortSignal) => Promise<RunProgress>;
  readonly visible?: () => boolean;
  readonly intervalMs?: number;
}) {
  const entries = new Map<string, Entry>();
  const publish = (entry: Entry, state: RunProgressState) => {
    entry.state = state;
    for (const listener of entry.listeners.keys()) listener();
  };
  const current = (runId: string, entry: Entry) => entries.get(runId) === entry;
  const intervalOf = (entry: Entry) => Math.min(...entry.listeners.values());
  const terminal = (entry: Entry) =>
    entry.state.kind === "fresh" && !isActiveRunStatus(entry.state.value.status);
  const schedule = (runId: string, entry: Entry, delay: number) => {
    const dueAt = Date.now() + delay;
    if (entry.timer !== undefined && entry.dueAt !== undefined && entry.dueAt <= dueAt) return;
    clearTimeout(entry.timer);
    entry.dueAt = dueAt;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.dueAt = undefined;
      void load(runId, entry);
    }, delay);
  };
  const load = async (runId: string, entry: Entry): Promise<void> => {
    if (!current(runId, entry) || !visible() || terminal(entry)) return;
    if (entry.controller) {
      entry.dirty = true;
      return;
    }
    const controller = new AbortController();
    entry.controller = controller;
    entry.dirty = false;
    try {
      const value = await read(runId, controller.signal);
      if (!current(runId, entry) || controller.signal.aborted) return;
      const previous = entry.state.kind === "loading" ? undefined : entry.state.value;
      if (value.run_id !== runId) throw new Error("Run activity identity mismatch");
      if (!entry.dirty && (!previous || value.through_sequence >= previous.through_sequence)) {
        publish(entry, { kind: "fresh", value });
      }
    } catch {
      if (current(runId, entry) && !controller.signal.aborted) {
        publish(entry, {
          kind: "stale",
          value: entry.state.kind === "loading" ? undefined : entry.state.value
        });
      }
    } finally {
      if (entry.controller !== controller) return;
      entry.controller = undefined;
      if (current(runId, entry) && visible() && !terminal(entry))
        schedule(runId, entry, entry.dirty ? 100 : intervalOf(entry));
    }
  };
  return {
    getSnapshot: (runId: string): RunProgressState | undefined => entries.get(runId)?.state,
    subscribe(
      runId: string,
      listener: () => void,
      options: { readonly intervalMs?: number } = {}
    ): () => void {
      let entry = entries.get(runId);
      if (!entry) {
        entry = {
          state: { kind: "loading" },
          listeners: new Map(),
          controller: undefined,
          timer: undefined,
          dueAt: undefined,
          dirty: false
        };
        entries.set(runId, entry);
      }
      const own = options.intervalMs ?? intervalMs;
      const shorter = entry.listeners.size > 0 && own < intervalOf(entry);
      entry.listeners.set(listener, own);
      if (entry.listeners.size === 1) void load(runId, entry);
      // `schedule` only ever moves a timer earlier, so a watcher joining a run that waits on the
      // long interval pulls the next check in without delaying anyone else.
      else if (shorter && !entry.controller && visible() && !terminal(entry))
        schedule(runId, entry, own);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size !== 0) return;
        entries.delete(runId);
        clearTimeout(entry.timer);
        entry.controller?.abort();
      };
    },
    invalidate({
      runId,
      sessionId
    }: {
      readonly runId?: string;
      readonly sessionId?: string;
    }): void {
      for (const [id, entry] of entries) {
        const value = entry.state.kind === "loading" ? undefined : entry.state.value;
        if (
          id !== runId &&
          (sessionId === undefined || (value !== undefined && value.session_id !== sessionId))
        )
          continue;
        if (entry.state.kind === "fresh" && !terminal(entry))
          publish(entry, { kind: "stale", value: entry.state.value });
        if (entry.controller) entry.dirty = true;
        else if (visible() && !terminal(entry)) schedule(id, entry, 100);
      }
    },
    visibilityChanged(): void {
      for (const [id, entry] of entries) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
        entry.dueAt = undefined;
        if (visible()) void load(id, entry);
        else {
          entry.controller?.abort();
          entry.controller = undefined;
          if (entry.state.kind === "fresh" && !terminal(entry))
            publish(entry, { kind: "stale", value: entry.state.value });
        }
      }
    }
  };
}

export function selectRunProgress({ state }: { readonly state: RunProgressState | undefined }): {
  readonly purpose: string | undefined;
  readonly line: string | null;
  readonly callId: string | null;
  readonly sessionId: string | null;
  readonly startedAt: string | null;
  readonly stale: boolean;
  readonly terminal: boolean;
} {
  const value = state?.kind === "loading" ? undefined : state?.value;
  const terminal = value !== undefined && !isActiveRunStatus(value.status);
  const current =
    terminal || state?.kind !== "fresh"
      ? undefined
      : value?.active_tools
          .flatMap((tool) => {
            const line = previewLine(tool.title)?.trim();
            return line ? [{ line, callId: tool.tool_call_id }] : [];
          })
          .at(-1);
  return {
    purpose: !terminal && state?.kind === "fresh" ? (value?.purpose ?? undefined) : undefined,
    line: current?.line ?? null,
    callId: current?.callId ?? null,
    sessionId: value?.session_id ?? null,
    startedAt: value?.started_at ?? null,
    stale: state?.kind === "stale",
    terminal
  };
}

const progress = createRunProgressStore({
  read: (runId, signal) => apiDecoded(runRoutes.progress(runId), runDecoders.progress, { signal }),
  visible: () => !document.hidden
});
let observers = 0;
const onVisibility = () => progress.visibilityChanged();

export function invalidateRunProgress(input: {
  readonly runId?: string;
  readonly sessionId?: string;
}): void {
  progress.invalidate(input);
}

export function subscribeRunProgress(
  runId: string,
  listener: () => void,
  options?: { readonly intervalMs?: number }
): () => void {
  if (observers++ === 0) document.addEventListener("visibilitychange", onVisibility);
  const release = progress.subscribe(runId, listener, options);
  return () => {
    release();
    if (--observers === 0) document.removeEventListener("visibilitychange", onVisibility);
  };
}

export const runProgressSnapshot = (runId: string): RunProgressState | undefined =>
  progress.getSnapshot(runId);
