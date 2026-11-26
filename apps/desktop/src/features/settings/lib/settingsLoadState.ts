import { FETCH_ERROR_MESSAGE } from "@/lib/dom/domErrors";
export function settingsErrorMessage(error: string): string {
  if (error === FETCH_ERROR_MESSAGE.failedToFetch) return "Couldn’t reach Arden.";
  return error;
}
