import type { NavigationEntry, WebContents } from "electron";
import type { BrowserTab } from "./browser-tab.cjs";
import { hostError } from "./browser-tool-errors.cjs";
import { pageLabel } from "./browser-url-policy.cjs";
import { errorMessage } from "./unknown.cjs";

const RESIDENCY_LIMITS = Object.freeze({
  maxIdleLive: 8,
  idleMs: 10 * 60_000,
  capGraceMs: 30_000
});

export interface ResidentTab {
  readonly id: string;
  readonly live: boolean;
  readonly lastUsedAt: number;
  readonly shown: boolean;
  readonly toolCall: boolean;
  readonly userControl: boolean;
  readonly media: boolean;
  readonly linked: boolean;
}

export interface SleepingPage {
  readonly url: string;
  readonly title: string;
  readonly entries: NavigationEntry[];
  readonly index: number;
}

function isProtected(tab: ResidentTab): boolean {
  return tab.shown || tab.toolCall || tab.userControl || tab.media || tab.linked;
}

export function tabsToUnload(
  tabs: readonly ResidentTab[],
  now: number,
  limits = RESIDENCY_LIMITS
): string[] {
  const idle = tabs
    .filter((tab) => tab.live && !isProtected(tab))
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const expired = idle.filter((tab) => now - tab.lastUsedAt >= limits.idleMs);
  const remaining = idle.filter((tab) => now - tab.lastUsedAt < limits.idleMs);
  const excess = remaining
    .slice(0, Math.max(0, remaining.length - limits.maxIdleLive))
    .filter((tab) => now - tab.lastUsedAt >= limits.capGraceMs);
  return [...expired, ...excess].map((tab) => tab.id);
}

export function residentTabs(
  tabs: readonly BrowserTab[],
  shown: ReadonlySet<string>
): ResidentTab[] {
  const liveGuest = (tab: BrowserTab): WebContents | null =>
    tab.sleeping === null && tab.guest !== null && !tab.guest.isDestroyed() ? tab.guest : null;
  const linked = tabs.filter((tab) => tab.openerTabId !== null && liveGuest(tab)?.opener);
  const openers = new Set(linked.map((tab) => tab.openerTabId));
  return tabs.map((tab) => {
    const guest = liveGuest(tab);
    return {
      id: tab.id,
      live: guest !== null,
      lastUsedAt: tab.lastUsedAt,
      shown: shown.has(tab.id),
      toolCall: tab.agentActive || tab.loads > 0 || tab.waking !== null,
      userControl: tab.ownership === "user",
      media: guest !== null && guest.isCurrentlyAudible(),
      linked: linked.includes(tab) || openers.has(tab.id)
    };
  });
}

export function sleepTab(tab: BrowserTab): WebContents | undefined {
  const guest = tab.guest;
  if (!guest || guest.isDestroyed()) return undefined;
  try {
    const history = guest.navigationHistory;
    const entries = history.getAllEntries();
    tab.sleeping = {
      ...pageLabel(guest),
      entries,
      index: Math.min(Math.max(0, history.getActiveIndex()), Math.max(0, entries.length - 1))
    };
  } catch {
    return undefined;
  }
  tab.guest = null;
  tab.revision += 1;
  return guest;
}

export interface WakeGuest {
  isDestroyed(): boolean;
  readonly navigationHistory: Pick<WebContents["navigationHistory"], "restore">;
}

async function restorePage(
  guest: WakeGuest,
  page: SleepingPage,
  load: (url: string) => Promise<void>,
  isAlive: () => boolean
): Promise<void> {
  if (page.entries.length > 0) {
    try {
      await guest.navigationHistory.restore({ entries: page.entries, index: page.index });
      return;
    } catch {}
  }
  if (!isAlive() || guest.isDestroyed()) return;
  await load(page.url);
}

export async function wakeTab<G extends WakeGuest>(
  tab: BrowserTab,
  {
    emit,
    mount,
    unmount,
    load,
    isAlive
  }: {
    emit: () => void;
    mount: () => G;
    unmount?: () => void;
    load: (guest: G, url: string) => Promise<void>;
    isAlive: () => boolean;
  }
): Promise<void> {
  const page = tab.sleeping;
  if (!page) return;
  tab.sleeping = null;
  tab.loadError = null;
  emit();
  await Promise.resolve();
  if (!isAlive()) {
    tab.waking = null;
    return;
  }
  let mounted = false;
  try {
    const guest = mount();
    mounted = true;
    await restorePage(guest, page, (url) => load(guest, url), isAlive);
  } catch (error) {
    if (mounted) {
      tab.guest = null;
      unmount?.();
    }
    tab.sleeping = page;
    tab.loadError = String(errorMessage(error));
    throw error;
  } finally {
    tab.waking = null;
    tab.lastUsedAt = Date.now();
    emit();
  }
}

const NO_WAKE: ReadonlySet<string> = new Set(["close", "open"]);

export function wakeForTool(
  manager: { wake(tabRef: string, sessionRef?: string): Promise<void> | undefined },
  sessionId: string,
  operation: { type: string; tabRef?: string }
): Promise<void> | undefined {
  if (operation.tabRef === undefined || NO_WAKE.has(operation.type)) return undefined;
  return manager.wake(operation.tabRef, sessionId)?.catch((cause) => {
    throw hostError(cause, "browser_unavailable", "The sleeping tab could not be opened again", {
      retryable: true
    });
  });
}
