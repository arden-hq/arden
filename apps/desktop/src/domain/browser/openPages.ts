import { PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { siteHost } from "@/lib/browser/siteHost";

export interface OpenPages {
  readonly pages: readonly [BrowserTab, ...BrowserTab[]];
  readonly browsing: boolean;
  readonly label: string;
}

export function openPages(
  tabs: readonly BrowserTab[],
  engagedTabs?: ReadonlySet<string>
): OpenPages | undefined {
  const isUsed = (tab: BrowserTab) => agentUsesTab(tab, engagedTabs?.has(tab.tab_ref) === true);
  const [lead, ...rest] = tabs
    .filter((tab) => !isEmptyNewTab(tab))
    .toSorted(
      (a, b) => Number(isUsed(b)) - Number(isUsed(a)) || b.agent_activity_at - a.agent_activity_at
    );
  if (lead === undefined) return undefined;
  const browsing = isUsed(lead);
  return { pages: [lead, ...rest], browsing, label: pagesLabel(browsing, lead, rest.length + 1) };
}

function pagesLabel(browsing: boolean, lead: BrowserTab, count: number): string {
  if (count > 1) return String(count);
  return siteHost(lead.url) || (browsing ? "Browsing" : "Browser");
}

const BLANK_PAGE_URL = "about:blank";

function isEmptyNewTab(tab: BrowserTab): boolean {
  const blank = !tab.url || tab.url === BLANK_PAGE_URL;
  return blank && tab.agent_activity_sequence === 0;
}

export type BrowserTabStatus =
  | { readonly kind: "working"; readonly action: string | null }
  | { readonly kind: "loading" }
  | { readonly kind: "sleeping" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "user" }
  | { readonly kind: "idle" };

export function tabStatus(tab: BrowserTab, engaged = false): BrowserTabStatus {
  if (tab.load_error) return { kind: "error", message: tab.load_error };
  if (tab.sleeping) return { kind: "sleeping" };
  if (tab.ownership === "agent" && (tab.agent_active || engaged)) {
    return { kind: "working", action: tab.agent_active ? tab.agent_action : "Working" };
  }
  if (tab.loading) return { kind: "loading" };
  if (tab.ownership === "user") return { kind: "user" };
  return { kind: "idle" };
}

export function agentInBrowserTab(
  tab: BrowserTab,
  now = Date.now(),
  lingerMs = PREVIEW_EXIT_DELAY_MS
): boolean {
  if (tab.ownership !== "agent") return false;
  if (tab.agent_active) return true;
  const releasedAt = tab.agent_released_at ?? 0;
  return releasedAt > 0 && now - releasedAt < lingerMs;
}

export function agentUsesTab(tab: BrowserTab, engaged = false): boolean {
  return tab.ownership === "agent" && (tab.agent_active || engaged);
}
