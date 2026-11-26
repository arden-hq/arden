import { PROGRESS_PURPOSE } from "@/lib/protocolValues/states";
import { TOOL_TITLE } from "@arden-hq/protocol/chat";
import type { ValueTable } from "@/lib/valueTable";
import { previewLine } from "@arden-hq/protocol/chat";
import {
  isActiveRunStatus,
  runDecoders,
  runRoutes,
  type RunProgress
} from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";
import { after, type Cancel } from "@/lib/dom/schedule";

export type RunProgressState =
  | { readonly kind: "loading" }
  | { readonly kind: "fresh"; readonly value: RunProgress }
  | { readonly kind: "stale"; readonly value: RunProgress }
  | { readonly kind: "unavailable" };

const RUN_PROGRESS_STATE_KIND: ValueTable<RunProgressState["kind"]> = {
  unavailable: "unavailable",
  fresh: "fresh",
  stale: "stale",
  loading: "loading"
};

const valueOf = (state: RunProgressState): RunProgress | undefined =>
  state.kind === RUN_PROGRESS_STATE_KIND.fresh || state.kind === RUN_PROGRESS_STATE_KIND.stale
    ? state.value
    : undefined;

const staleOf = (state: RunProgressState): RunProgressState => {
  const value = valueOf(state);
  return value === undefined ? { kind: "unavailable" } : { kind: "stale", value };
};

interface RunProgressStore {
  readonly getSnapshot: (runId: string) => RunProgressState | null;
  readonly subscribe: (
    runId: string,
    listener: () => void,
    watchIntervalMs: number | null
  ) => () => void;
  readonly invalidate: (target: RunProgressTarget) => void;
  readonly visibilityChanged: () => void;
}

interface Entry {
  state: RunProgressState;
  readonly listeners: Map<() => void, number>;
  controller: AbortController | null;
  cancel: Cancel | null;
  dueAt: number | null;
  dirty: boolean;
}

export const RUN_PROGRESS_TARGET = { run: "run", session: "session" } as const;

export type RunProgressTarget =
  | { readonly kind: typeof RUN_PROGRESS_TARGET.run; readonly runId: string }
  | { readonly kind: typeof RUN_PROGRESS_TARGET.session; readonly sessionId: string };

function targets(target: RunProgressTarget, id: string, value: RunProgress | undefined): boolean {
  switch (target.kind) {
    case RUN_PROGRESS_TARGET.run:
      return id === target.runId;
    case RUN_PROGRESS_TARGET.session:
      return value !== undefined && value.session_id === target.sessionId;
  }
}

function statedPurpose(
  value: { readonly purpose: { readonly kind: string; readonly text?: string } } | undefined
): string | null {
  return value?.purpose.kind === PROGRESS_PURPOSE.stated ? (value.purpose.text ?? null) : null;
}

export function createRunProgressStore({
  read,
  visible,
  intervalMs
}: {
  readonly read: (runId: string, signal: AbortSignal) => Promise<RunProgress>;
  readonly visible: () => boolean;
  readonly intervalMs: number;
}): RunProgressStore {
  const entries = new Map<string, Entry>();
  const publish = (entry: Entry, state: RunProgressState) => {
    entry.state = state;
    for (const listener of entry.listeners.keys()) listener();
  };
  const current = (runId: string, entry: Entry) => entries.get(runId) === entry;
  const intervalOf = (entry: Entry) => Math.min(...entry.listeners.values());
  const terminal = (entry: Entry) =>
    entry.state.kind === RUN_PROGRESS_STATE_KIND.fresh &&
    !isActiveRunStatus(entry.state.value.status);
  const schedule = (runId: string, entry: Entry, delay: number) => {
    const dueAt = Date.now() + delay;
    if (entry.cancel !== null && entry.dueAt !== null && entry.dueAt <= dueAt) return;
    entry.cancel?.();
    entry.dueAt = dueAt;
    entry.cancel = after(delay, () => {
      entry.cancel = null;
      entry.dueAt = null;
      void load(runId, entry);
    });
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
      const previous = valueOf(entry.state);
      if (value.run_id !== runId) throw new Error("Run activity identity mismatch");
      if (!entry.dirty && (!previous || value.through_sequence >= previous.through_sequence)) {
        publish(entry, { kind: "fresh", value });
      }
    } catch {
      if (current(runId, entry) && !controller.signal.aborted) {
        publish(entry, staleOf(entry.state));
      }
    } finally {
      if (entry.controller !== controller) return;
      entry.controller = null;
      if (current(runId, entry) && visible() && !terminal(entry))
        schedule(runId, entry, entry.dirty ? 100 : intervalOf(entry));
    }
  };
  return {
    getSnapshot: (runId: string): RunProgressState | null => entries.get(runId)?.state ?? null,
    subscribe(runId: string, listener: () => void, watchIntervalMs: number | null): () => void {
      let entry = entries.get(runId);
      if (!entry) {
        entry = {
          state: { kind: "loading" },
          listeners: new Map(),
          controller: null,
          cancel: null,
          dueAt: null,
          dirty: false
        };
        entries.set(runId, entry);
      }
      const own = watchIntervalMs ?? intervalMs;
      const shorter = entry.listeners.size > 0 && own < intervalOf(entry);
      entry.listeners.set(listener, own);
      if (entry.listeners.size === 1) void load(runId, entry);
      else if (shorter && !entry.controller && visible() && !terminal(entry))
        schedule(runId, entry, own);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size !== 0) return;
        entries.delete(runId);
        entry.cancel?.();
        entry.controller?.abort();
      };
    },
    invalidate(target: RunProgressTarget): void {
      for (const [id, entry] of entries) {
        if (!targets(target, id, valueOf(entry.state))) continue;
        if (entry.state.kind === RUN_PROGRESS_STATE_KIND.fresh && !terminal(entry))
          publish(entry, { kind: "stale", value: entry.state.value });
        if (entry.controller) entry.dirty = true;
        else if (visible() && !terminal(entry)) schedule(id, entry, 100);
      }
    },
    visibilityChanged(): void {
      for (const [id, entry] of entries) {
        entry.cancel?.();
        entry.cancel = null;
        entry.dueAt = null;
        if (visible()) void load(id, entry);
        else {
          entry.controller?.abort();
          entry.controller = null;
          if (entry.state.kind === RUN_PROGRESS_STATE_KIND.fresh && !terminal(entry))
            publish(entry, { kind: "stale", value: entry.state.value });
        }
      }
    }
  };
}

export function selectRunProgress({ state }: { readonly state: RunProgressState | null }): {
  readonly purpose: string | null;
  readonly line: string | null;
  readonly callId: string | null;
  readonly sessionId: string | null;
  readonly startedAt: string | null;
  readonly stale: boolean;
  readonly terminal: boolean;
} {
  const value = state === null ? undefined : valueOf(state);
  const terminal = value !== undefined && !isActiveRunStatus(value.status);
  const current =
    terminal || state?.kind !== RUN_PROGRESS_STATE_KIND.fresh
      ? undefined
      : value?.active_tools
          .flatMap((tool) => {
            const line = previewLine(
              tool.title.kind === TOOL_TITLE.titled ? tool.title.title : null
            )?.trim();
            return line ? [{ line, callId: tool.tool_call_id }] : [];
          })
          .at(-1);
  return {
    purpose:
      !terminal && state?.kind === RUN_PROGRESS_STATE_KIND.fresh ? statedPurpose(value) : null,
    line: current?.line ?? null,
    callId: current?.callId ?? null,
    sessionId: value?.session_id ?? null,
    startedAt: value?.started_at ?? null,
    stale:
      state?.kind === RUN_PROGRESS_STATE_KIND.stale ||
      state?.kind === RUN_PROGRESS_STATE_KIND.unavailable,
    terminal
  };
}

const progress = createRunProgressStore({
  read: (runId, signal) => apiDecoded(runRoutes.progress(runId), runDecoders.progress, { signal }),
  visible: () => !document.hidden,
  intervalMs: 5_000
});
let observers = 0;
const onVisibility = () => progress.visibilityChanged();

export function invalidateRunProgress(input: RunProgressTarget): void {
  progress.invalidate(input);
}

export function subscribeRunProgress(
  runId: string,
  listener: () => void,
  watchIntervalMs: number | null
): () => void {
  if (observers++ === 0) document.addEventListener("visibilitychange", onVisibility);
  const release = progress.subscribe(runId, listener, watchIntervalMs);
  return () => {
    release();
    if (--observers === 0) document.removeEventListener("visibilitychange", onVisibility);
  };
}

export const runProgressSnapshot = (runId: string): RunProgressState | null =>
  progress.getSnapshot(runId);
