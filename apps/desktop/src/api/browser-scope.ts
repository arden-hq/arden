import {
  browserScopeDecoder,
  type BrowserScopeInput,
  type BrowserScopeSnapshot
} from "@arden-hq/protocol/browser-scope";
import { apiDecoded } from "@/api/core";

export function fetchBrowserScope(
  input: BrowserScopeInput,
  signal: AbortSignal
): Promise<BrowserScopeSnapshot> {
  return apiDecoded("/browser/scope", browserScopeDecoder, {
    method: "POST",
    body: JSON.stringify(input),
    signal
  });
}
