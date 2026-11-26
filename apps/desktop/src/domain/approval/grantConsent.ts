import {
  GOOGLE_GRANTS,
  googleAccountHasGrant,
  type GoogleAccount,
  type GoogleGrant
} from "@arden-hq/protocol/google";
import { GOOGLE_AUTHORIZATION_STATUS } from "@/lib/protocolValues/google";

const CONSENT_POLL_MS = 1_500;

export interface GrantNeed {
  readonly grant: GoogleGrant;
  readonly account: string;
}

export interface GrantConsentDeps {
  listAccounts: () => Promise<ReadonlyArray<GoogleAccount>>;
  startConsent: (
    accountId: string,
    grant: GoogleGrant
  ) => Promise<{ readonly authorizationUrl: string; readonly expiresAt: string }>;
  openAuthorization: (url: string) => Promise<void>;
  pause: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
}

function accountFor(accounts: ReadonlyArray<GoogleAccount>, need: GrantNeed) {
  const wanted = need.account.toLowerCase();
  const { service } = GOOGLE_GRANTS[need.grant];
  return accounts.find(
    (account) =>
      account.email.toLowerCase() === wanted &&
      account.authorizations.some((authorization) => authorization.service === service)
  );
}

function grantMissing(account: GoogleAccount, grant: GoogleGrant): boolean {
  const { service } = GOOGLE_GRANTS[grant];
  const authorization = account.authorizations.find((item) => item.service === service);
  return (
    authorization?.status === GOOGLE_AUTHORIZATION_STATUS.ready &&
    !googleAccountHasGrant(account, grant)
  );
}

export async function ensureGoogleGrant(
  { need, signal }: { need: GrantNeed; signal: AbortSignal },
  deps: GrantConsentDeps
): Promise<void> {
  const account = accountFor(await deps.listAccounts(), need);
  if (account === undefined || !grantMissing(account, need.grant)) return;
  const consent = await deps.startConsent(account.id, need.grant);
  await deps.openAuthorization(consent.authorizationUrl);
  const deadline = Date.parse(consent.expiresAt);
  while (deps.now() < deadline) {
    await deps.pause(CONSENT_POLL_MS, signal);
    const current = (await deps.listAccounts()).find((candidate) => candidate.id === account.id);
    if (current !== undefined && googleAccountHasGrant(current, need.grant)) {
      signal.throwIfAborted();
      return;
    }
  }
  throw new GoogleConsentTimeout();
}

export async function approveWhenGranted(
  need: GrantNeed | undefined,
  ensure: (need: GrantNeed) => Promise<void>
): Promise<void> {
  if (need !== undefined) await ensure(need);
}

export class GoogleConsentTimeout extends Error {
  constructor() {
    super("Google permission was not confirmed before the request expired.");
  }
}
