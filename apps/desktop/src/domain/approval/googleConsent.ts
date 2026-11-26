import { GoogleConsentTimeout, type GrantNeed } from "./grantConsent";

export class GooglePermissionIssue extends Error {
  constructor(
    readonly need: GrantNeed,
    cause: unknown
  ) {
    super(
      cause instanceof GoogleConsentTimeout
        ? "Google permission was not confirmed before the request expired."
        : "Couldn’t complete the Google permission request. Try again.",
      { cause }
    );
  }
}

export const GOOGLE_CONSENT_STATE_KIND = {
  failed: "failed",
  waiting: "waiting"
} as const;

export type GoogleConsentState =
  | { readonly kind: typeof GOOGLE_CONSENT_STATE_KIND.waiting; readonly need: GrantNeed }
  | {
      readonly kind: typeof GOOGLE_CONSENT_STATE_KIND.failed;
      readonly need: GrantNeed;
      readonly issue: GooglePermissionIssue;
    };

export function googleConsentKey(need: GrantNeed): string {
  return JSON.stringify([need.account.toLowerCase(), need.grant]);
}

export class GoogleConsent {
  private readonly running = new Map<string, Promise<void>>();
  private states = new Map<string, GoogleConsentState>();
  private readonly listeners = new Set<() => void>();
  constructor(private readonly ensure: (need: GrantNeed) => Promise<void>) {}
  readonly snapshot = (): ReadonlyMap<string, GoogleConsentState> => this.states;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  request(need: GrantNeed): Promise<void> {
    const key = googleConsentKey(need);
    const held = this.running.get(key);
    if (held) return held;
    const started = Promise.resolve()
      .then(() => this.ensure(need))
      .then(
        () => {
          this.update(key, undefined);
        },
        (cause: unknown) => {
          const issue = new GooglePermissionIssue(need, cause);
          this.update(key, { kind: "failed", need, issue });
          throw issue;
        }
      )
      .finally(() => {
        this.running.delete(key);
      });
    this.running.set(key, started);
    this.update(key, { kind: "waiting", need });
    return started;
  }
  private update(key: string, state: GoogleConsentState | undefined): void {
    this.states = new Map(this.states);
    if (state) this.states.set(key, state);
    else this.states.delete(key);
    for (const listener of this.listeners) listener();
  }
}
