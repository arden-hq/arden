import { RecoveryDeadline, recoveryRetryDelay } from "@/lib/data/recoveryPolicy";
import type { SessionSync } from "@/session-sync/registry";
import type { RecoveryEpisode, SessionSyncTimerAdapter } from "@/session-sync/runtimeTypes";
import {
  SESSION_SYNC_RESUME_MODE,
  SESSION_SYNC_STATE_PHASE,
  type SessionSyncState,
  type SessionSyncTransportFailure
} from "@/session-sync/stateMachineTypes";

const MAX_COLD_RESUME_ATTEMPTS = 2;

export function isExplicitRefreshTransition<Content, EventPayload>(
  prior: SessionSyncState<Content, EventPayload>,
  state: SessionSyncState<Content, EventPayload>
): boolean {
  if (
    state.phase === SESSION_SYNC_STATE_PHASE.resuming &&
    state.mode === SESSION_SYNC_RESUME_MODE.cold &&
    state.retryFailure === undefined &&
    state.overflowRestarts === 0 &&
    (prior.phase === SESSION_SYNC_STATE_PHASE.failed || state.generation !== prior.generation)
  ) {
    return true;
  }
  return (
    (state.phase === SESSION_SYNC_STATE_PHASE.resuming ||
      state.phase === SESSION_SYNC_STATE_PHASE.catchingUp) &&
    state.refreshQueued &&
    !(
      (prior.phase === SESSION_SYNC_STATE_PHASE.resuming ||
        prior.phase === SESSION_SYNC_STATE_PHASE.catchingUp) &&
      prior.refreshQueued
    )
  );
}

export class SessionRecoveries<Content, EventPayload, TimerHandle> {
  readonly #episodes = new Map<string, RecoveryEpisode<TimerHandle>>();
  readonly #singleProbes = new Set<string>();
  readonly #timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly #now: () => number;
  readonly #suspended: () => boolean;
  readonly #onExpire: (
    sync: SessionSync<Content, EventPayload>,
    episode: RecoveryEpisode<TimerHandle>
  ) => void;

  constructor({
    timers,
    now,
    suspended,
    onExpire
  }: {
    readonly timers: SessionSyncTimerAdapter<TimerHandle>;
    readonly now: () => number;
    readonly suspended: () => boolean;
    readonly onExpire: (
      sync: SessionSync<Content, EventPayload>,
      episode: RecoveryEpisode<TimerHandle>
    ) => void;
  }) {
    this.#timers = timers;
    this.#now = now;
    this.#suspended = suspended;
    this.#onExpire = onExpire;
  }

  get(sessionId: string): RecoveryEpisode<TimerHandle> | undefined {
    return this.#episodes.get(sessionId);
  }

  begin(sync: SessionSync<Content, EventPayload>): RecoveryEpisode<TimerHandle> {
    let episode = this.#episodes.get(sync.sessionId);
    if (episode === undefined) {
      episode = {
        deadline: new RecoveryDeadline({
          timers: this.#timers,
          now: this.#now,
          suspended: this.#suspended()
        }),
        attempts: 0,
        coldResumeAttempts: 0,
        failure: {
          reason: "transport",
          kind: "error",
          message: "Arden isn’t answering right now."
        },
        retry: undefined,
        failed: false
      };
      this.#episodes.set(sync.sessionId, episode);
      this.armDeadline(sync, episode);
    }
    return episode;
  }

  armDeadline(
    sync: SessionSync<Content, EventPayload>,
    episode: RecoveryEpisode<TimerHandle>
  ): void {
    episode.deadline.arm({
      suspended: this.#suspended(),
      settled: episode.failed,
      onExpire: () => this.#onExpire(sync, episode)
    });
  }

  beginProbe(id: string): boolean {
    if (this.#singleProbes.has(id)) return false;
    this.clear(id);
    this.#singleProbes.add(id);
    return true;
  }

  reset(id: string): void {
    this.#singleProbes.delete(id);
    this.clear(id);
  }

  cancelRetry(id: string): void {
    const episode = this.#episodes.get(id);
    if (episode?.retry === undefined) return;
    this.#timers.cancel({ timer: episode.retry });
    episode.retry = undefined;
  }

  settle(episode: RecoveryEpisode<TimerHandle>): void {
    episode.failed = true;
    if (episode.retry !== undefined) this.#timers.cancel({ timer: episode.retry });
    episode.deadline.cancel();
    episode.retry = undefined;
  }

  scheduleTransportRetry(
    sync: SessionSync<Content, EventPayload>,
    options: {
      readonly failure: SessionSyncTransportFailure | undefined;
      readonly serviceFailed: boolean;
      readonly serviceReady: boolean;
      readonly onExhaust: (episode: RecoveryEpisode<TimerHandle>) => void;
      readonly onAttempt: () => void;
    }
  ): void {
    const episode = this.begin(sync);
    if (episode.failed) return;
    if (options.failure !== undefined) episode.failure = options.failure;
    if (
      (options.failure !== undefined && this.#singleProbes.has(sync.sessionId)) ||
      options.serviceFailed
    ) {
      options.onExhaust(episode);
      return;
    }
    if (!options.serviceReady || episode.retry !== undefined) return;
    const delayMs = recoveryRetryDelay(episode.attempts++);
    episode.retry = this.#timers.schedule({
      delayMs,
      onFire: () => {
        episode.retry = undefined;
        options.onAttempt();
      }
    });
  }

  scheduleColdResume(
    sync: SessionSync<Content, EventPayload>,
    options: { readonly serviceReady: boolean; readonly onRefresh: () => void }
  ): void {
    if (this.#singleProbes.has(sync.sessionId)) {
      this.clear(sync.sessionId);
      return;
    }
    if (!options.serviceReady) {
      this.cancelRetry(sync.sessionId);
      return;
    }
    const episode = this.begin(sync);
    if (episode.failed || episode.coldResumeAttempts >= MAX_COLD_RESUME_ATTEMPTS) {
      this.settle(episode);
      return;
    }
    if (episode.retry !== undefined) return;
    const delayMs = recoveryRetryDelay(episode.coldResumeAttempts++);
    episode.retry = this.#timers.schedule({
      delayMs,
      onFire: () => {
        episode.retry = undefined;
        options.onRefresh();
      }
    });
  }

  clear(id: string): void {
    const episode = this.#episodes.get(id);
    if (episode === undefined) return;
    if (episode.retry !== undefined) this.#timers.cancel({ timer: episode.retry });
    episode.deadline.cancel();
    this.#episodes.delete(id);
  }

  clearAll(): void {
    this.#singleProbes.clear();
    for (const id of [...this.#episodes.keys()]) this.clear(id);
  }
}
