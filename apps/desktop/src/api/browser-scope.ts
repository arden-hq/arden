import type { BrowserScopeInput, BrowserScopeSnapshot } from "@arden-hq/protocol/browser-scope";
import { apiJson } from "@/api/core";

export function fetchBrowserScope(
  input: BrowserScopeInput,
  signal: AbortSignal
): Promise<BrowserScopeSnapshot> {
  return apiJson("/browser/scope", {
    method: "POST",
    body: JSON.stringify(input),
    signal
  });
}
