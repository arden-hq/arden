import { allowGoogleGrant } from "@/actions/googleGrant";

export async function allowDrafts(
  email: string,
  signal: AbortSignal,
  onConsent: () => void
): Promise<void> {
  await allowGoogleGrant({ grant: "gmail_drafts", account: email }, signal, onConsent);
}
