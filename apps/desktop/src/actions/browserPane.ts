import { openTabForTyping } from "@/lib/browser/addressFocus";
import { browserBridge } from "@/lib/desktop/bridge";
import { getState } from "@/stores";

export function openBrowserPage(tabRef: string): void {
  void browserBridge().select(tabRef);
  getState().showBrowserPane();
}

export async function openBrowserOnNewTab(): Promise<void> {
  await openTabForTyping({});
  getState().showBrowserPane();
}

export function closeBrowserPages(tabRefs: readonly string[]): void {
  for (const tabRef of tabRefs) void browserBridge().close(tabRef);
}
