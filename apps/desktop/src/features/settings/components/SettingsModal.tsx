import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { useCallback, useEffect, useRef, useState } from "react";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { useStore } from "@/stores";
import { panelOf } from "@/stores/workspace";
import { isAppSettingsTab } from "@/lib/navigation/appDestination";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { fetchServerConfig } from "@/actions/server";
import { SettingsPage } from "@/features/settings/components/SettingsPage";
import { ICON } from "@/lib/theme/icons";
import { SurfaceHead } from "@/components/layout/Layout";
import { PageModal } from "@/components/ui/PageModal";
import { createTabs } from "@/components/ui/Tabs";
import { TabsGroup } from "@/components/ui/TabsGroup";
import { TabPanels } from "@/components/ui/TabPanels";
import { useTabDirection } from "@/components/ui/useTabDirection";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import "@/features/settings/settings.css";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_TABS,
  type TabId
} from "@/features/settings/components/settingsTabs";

const { Tabs, Tab: TabItem } = createTabs<TabId>();

interface SettingsNavContextMenuState extends ContextMenuPosition {
  tab: TabId;
}

const SETTINGS_TAB_IDS = SETTINGS_NAV_GROUPS.flatMap((group) => group.tabs.map((tab) => tab.id));

const isSettingsTab = (tab: string | null): tab is TabId =>
  tab !== null && Object.hasOwn(SETTINGS_TABS, tab);

const LAST_TAB_KEY = "arden.desktop.settings.tab";
const FIRST_RUN_TAB: TabId = "models";

function availableTab(tab: TabId | null): TabId {
  return tab ?? FIRST_RUN_TAB;
}

function loadLastTab(): TabId | null {
  const stored = readStoredText(LAST_TAB_KEY) ?? null;
  return isSettingsTab(stored) ? stored : null;
}

export function SettingsModal() {
  const requestedTab = useStore((s) => panelOf(s.workspace, "settings")?.tab ?? null);
  const open = useStore((s) => s.workspace?.panel === "settings");
  const closePanel = useStore((s) => s.closePanel);
  const closeSettings = useCallback(() => closePanel("settings"), [closePanel]);
  const contentRef = useRef<HTMLElement>(null);

  const [active, setActive] = useState<TabId>(() => availableTab(loadLastTab()));
  const [navContextMenu, setNavContextMenu] = useState<SettingsNavContextMenuState | null>(null);
  const direction = useTabDirection(SETTINGS_TAB_IDS, active);
  const activeTab = SETTINGS_TABS[active];
  const ActivePanel = activeTab.Panel;

  useEffect(() => {
    if (!open) return;
    void fetchServerConfig();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => contentRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the last tab comes from browser storage, which is impure in render
    if (open) setActive(availableTab(requestedTab ?? loadLastTab()));
  }, [open, requestedTab]);

  useEffect(() => {
    if (!open) return;
    writeStoredText(LAST_TAB_KEY, active);
  }, [active, open]);

  const selectSection = useCallback((tab: TabId) => setActive(tab), []);

  const openNavContextMenu = useCallback(
    (tab: TabId, at: ContextMenuPosition) => setNavContextMenu({ tab, ...at }),
    []
  );

  return (
    <PageModal open={open} onClose={closeSettings} ariaLabel="Settings" size="xxl" fullHeight>
      <div className="board-settings">
        <aside className="settings-nav flex flex-col overflow-hidden">
          <SurfaceHead title="Settings" row />
          <EdgeScroll className="settings-nav-scroll scroll-thin" data-surface-line="surface">
            <Tabs
              value={active}
              onChange={selectSection}
              variant="sidebar"
              orientation="vertical"
              label="Settings sections"
            >
              {SETTINGS_NAV_GROUPS.map((group) => (
                <TabsGroup key={group.id} label={group.label}>
                  {group.tabs.map((tab) => {
                    const Icon = tab.icon;
                    return (
                      <div
                        key={tab.id}
                        className="contents"
                        onContextMenu={(event) => {
                          event.preventDefault();
                          const trigger =
                            event.target instanceof Element
                              ? event.target.closest<HTMLElement>('[role="tab"]')
                              : null;
                          if (trigger) openNavContextMenu(tab.id, menuAtPointer(event, trigger));
                        }}
                        onKeyDown={(event) => {
                          if (!isMenuKey(event)) return;
                          const trigger =
                            event.target instanceof Element
                              ? event.target.closest<HTMLElement>('[role="tab"]')
                              : null;
                          if (!trigger) return;
                          event.preventDefault();
                          openNavContextMenu(tab.id, menuAtRow(trigger));
                        }}
                      >
                        <TabItem value={tab.id}>
                          <span className="grid h-4 w-4 shrink-0 place-items-center">
                            <Icon size={ICON.LG} />
                          </span>
                          <span className="truncate">{tab.label}</span>
                        </TabItem>
                      </div>
                    );
                  })}
                </TabsGroup>
              ))}
            </Tabs>
          </EdgeScroll>
        </aside>
        <ContextMenu
          state={navContextMenu}
          onClose={() => setNavContextMenu(null)}
          ariaLabel="Settings section actions"
          entries={
            navContextMenu
              ? [
                  {
                    id: "open-section",
                    label: "Open",
                    run: () => selectSection(navContextMenu.tab)
                  },
                  ...(isAppSettingsTab(navContextMenu.tab)
                    ? [
                        { id: "divider:copy", type: "separator" as const },
                        copyLinkEntry({ kind: "settings", tab: navContextMenu.tab })
                      ]
                    : [])
                ]
              : []
          }
        />

        <main
          ref={contentRef}
          className="board-settings-content focus-visible:outline-none"
          tabIndex={-1}
          autoFocus
        >
          <TabPanels value={active} direction={direction} axis="y" size="height">
            <SettingsPage title={activeTab.label} onClose={closeSettings}>
              <ActivePanel />
            </SettingsPage>
          </TabPanels>
        </main>
      </div>
    </PageModal>
  );
}
