import { RecoveryDeadline } from "@/lib/data/recoveryPolicy";
import type { SessionSync } from "@/session-sync/registry";
import type { RecoveryEpisode, SessionSyncTimerAdapter } from "@/session-sync/runtimeTypes";

export class SessionRecoveries<Content, EventPayload, TimerHandle> {
  readonly #episodes = new Map<string, RecoveryEpisode<TimerHandle>>();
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

  clear(id: string): void {
    const episode = this.#episodes.get(id);
    if (episode === undefined) return;
    if (episode.retry !== undefined) this.#timers.cancel({ timer: episode.retry });
    episode.deadline.cancel();
    this.#episodes.delete(id);
  }

  clearAll(): void {
    for (const id of [...this.#episodes.keys()]) this.clear(id);
  }
}
