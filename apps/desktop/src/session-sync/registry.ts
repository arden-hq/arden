import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import {
  type SessionDocument,
  type SessionSyncCommand,
  type SessionSyncInput,
  type SessionSyncReducer,
  type SessionSyncResumeMode,
  type SessionSyncState
} from "@/session-sync/stateMachineTypes";
import { toError } from "@arden-hq/std/errors";
import { after, type Cancel } from "@/lib/dom/schedule";

export interface SessionSync<Content, Event> {
  readonly sessionId: string;
  getSnapshot: () => SessionSyncState<Content, Event>;
  subscribe: (listener: () => void) => () => void;
  dispatch: (input: SessionSyncInput<Content, Event>) => void;
}

export interface SessionSyncLease<Content, Event> {
  readonly sync: SessionSync<Content, Event>;
  release: () => void;
}

export interface SessionSyncRegistryOptions<Content, Event> {
  readonly reducer: SessionSyncReducer<Content, Event>;
  readonly onError?: ((error: Error) => void) | undefined;
  readonly canRetain?: ((document: SessionDocument<Content>) => boolean) | undefined;
  readonly execute: (command: SessionSyncCommand, sync: SessionSync<Content, Event>) => void;
}

interface RegistryEntry<Content, Event> {
  readonly sync: SessionSync<Content, Event>;
}

const MAX_RETAINED_SESSIONS = 32;

interface RetainedSession<Content> {
  readonly document: SessionDocument<Content>;
  readonly appliedSequence: number;
}

export class SessionSyncRegistry<Content, Event> {
  readonly #entries = new Map<string, RegistryEntry<Content, Event>>();
  readonly #lastGenerationBySession = new Map<string, number>();
  readonly #retained = new Map<string, RetainedSession<Content>>();
  readonly #reducer: SessionSyncReducer<Content, Event>;
  readonly #execute: SessionSyncRegistryOptions<Content, Event>["execute"];
  readonly #canRetain: (document: SessionDocument<Content>) => boolean;
  readonly #onError: (error: Error) => void;

  constructor({
    reducer,
    execute,
    canRetain = () => true,
    onError = (error) => console.error("[arden] Session sync subscriber failed", error)
  }: SessionSyncRegistryOptions<Content, Event>) {
    this.#reducer = reducer;
    this.#execute = execute;
    this.#canRetain = canRetain;
    this.#onError = onError;
  }

  acquire({
    sessionId,
    initialMode,
    preview
  }: {
    sessionId: string;
    initialMode: SessionSyncResumeMode;
    preview?: SessionDocument<Content>;
  }): SessionSyncLease<Content, Event> {
    const existing = this.#entries.get(sessionId);
    const retained =
      existing === undefined && initialMode === "incremental" && preview === undefined
        ? this.#takeRetained(sessionId)
        : undefined;
    const entry = existing ?? this.#createEntry(sessionId, retained);
    if (preview !== undefined) {
      entry.sync.dispatch({
        type: "cache_preview_received",
        sessionId,
        document: preview
      });
    }
    entry.sync.dispatch({ type: "observer_acquired", sessionId, initialMode });

    let released = false;
    return {
      sync: entry.sync,
      release: () => {
        if (released) return;
        released = true;
        entry.sync.dispatch({ type: "observer_released", sessionId });
        const state = entry.sync.getSnapshot();
        if (state.phase !== "closed" || state.observerCount !== 0) return;
        if (this.#entries.get(sessionId) !== entry) return;
        this.#lastGenerationBySession.set(sessionId, state.generation);
        if (
          state.projection.kind === "authoritative" &&
          state.appliedSequence > 0 &&
          this.#canRetain(state.projection.document)
        ) {
          this.#rememberRetained(sessionId, {
            document: state.projection.document,
            appliedSequence: state.appliedSequence
          });
        }
        this.#entries.delete(sessionId);
      }
    };
  }

  get({ sessionId }: { sessionId: string }): SessionSync<Content, Event> | undefined {
    return this.#entries.get(sessionId)?.sync;
  }

  hasRetained(sessionId: string): boolean {
    return this.#retained.has(sessionId);
  }

  get size(): number {
    return this.#entries.size;
  }

  #takeRetained(sessionId: string): RetainedSession<Content> | undefined {
    const retained = this.#retained.get(sessionId);
    if (retained !== undefined) this.#retained.delete(sessionId);
    return retained;
  }

  #rememberRetained(sessionId: string, retained: RetainedSession<Content>): void {
    this.#retained.delete(sessionId);
    this.#retained.set(sessionId, retained);
    if (this.#retained.size > MAX_RETAINED_SESSIONS) {
      const oldest = this.#retained.keys().next();
      if (oldest.done !== true) this.#retained.delete(oldest.value);
    }
  }

  #createEntry(
    sessionId: string,
    retained?: RetainedSession<Content>
  ): RegistryEntry<Content, Event> {
    const listeners = new Set<() => void>();
    let state = createSessionSyncState<Content, Event>({
      sessionId,
      generation: this.#lastGenerationBySession.get(sessionId) ?? 0,
      ...(retained === undefined
        ? {}
        : {
            appliedSequence: retained.appliedSequence,
            projection: { kind: "authoritative", document: retained.document }
          })
    });

    const sync: SessionSync<Content, Event> = {
      sessionId,
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispatch: (input) => {
        const transition = this.#reducer(state, input);
        if (transition.state === state && transition.commands.length === 0) return;
        state = transition.state;
        noteListenerNotification();
        const errors: Error[] = [];
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch (cause) {
            errors.push(toError(cause));
          }
        }
        for (const command of transition.commands) this.#execute(command, sync);
        for (const error of errors) this.#onError(error);
      }
    };
    const entry = { sync } satisfies RegistryEntry<Content, Event>;
    this.#entries.set(sessionId, entry);
    return entry;
  }
}

const NOTIFICATION_BURST_LIMIT = 30;
let notificationsThisTask = 0;
let burstFlush: Cancel | null = null;
function noteListenerNotification(): void {
  if (!import.meta.env.DEV) return;
  notificationsThisTask += 1;
  if (burstFlush === null) {
    burstFlush = after(0, () => {
      notificationsThisTask = 0;
      burstFlush = null;
    });
  }
  if (notificationsThisTask === NOTIFICATION_BURST_LIMIT) {
    console.warn(
      `[arden] ${NOTIFICATION_BURST_LIMIT} session-sync notifications in one task`,
      new Error().stack
    );
  }
}
