import { siteHost } from "@/lib/browser/siteHost";
import { BROWSER_TAB_OWNERSHIP } from "@/lib/desktop/bridgeValues";

export interface OpenPages {
  readonly pages: readonly [BrowserTab, ...BrowserTab[]];
  readonly browsing: boolean;
  readonly label: string;
}

export function openPages(
  tabs: readonly BrowserTab[],
  engaged: ReadonlySet<string>
): OpenPages | undefined {
  const [lead, ...rest] = tabs
    .filter((tab) => !isEmptyNewTab(tab))
    .toSorted(
      (a, b) =>
        Number(agentUsesTab(b, engaged)) - Number(agentUsesTab(a, engaged)) ||
        b.agent_activity_at - a.agent_activity_at
    );
  if (lead === undefined) return undefined;
  const browsing = agentUsesTab(lead, engaged);
  return { pages: [lead, ...rest], browsing, label: pagesLabel(browsing, lead, rest.length + 1) };
}

function pagesLabel(browsing: boolean, lead: BrowserTab, count: number): string {
  if (browsing) return "Browsing";
  return count === 1 ? siteHost(lead.url) : `${count} pages`;
}

const BLANK_PAGE_URL = "about:blank";

function isEmptyNewTab(tab: BrowserTab): boolean {
  const blank = !tab.url || tab.url === BLANK_PAGE_URL;
  return blank && tab.agent_activity_sequence === 0;
}

export function agentUsesTab(tab: BrowserTab, engaged: ReadonlySet<string>): boolean {
  return (
    tab.ownership === BROWSER_TAB_OWNERSHIP.agent && (tab.agent_active || engaged.has(tab.tab_ref))
  );
}
