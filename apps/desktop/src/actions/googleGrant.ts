import type { GrantNeed } from "@/domain/approval/grantConsent";
import { googleConsent } from "@/stores/googleConsent";

export async function allowGoogleGrant(
  need: GrantNeed,
  signal: AbortSignal = new AbortController().signal,
  onConsent?: () => void
): Promise<void> {
  signal.throwIfAborted();
  onConsent?.();
  await googleConsent().request(need);
  signal.throwIfAborted();
}
