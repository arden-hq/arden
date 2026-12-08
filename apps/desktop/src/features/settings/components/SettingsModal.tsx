import { useCallback, useRef, useState, type ComponentType } from "react";
import { fetchServerConfig } from "@/actions/server";
import {
  Activity01,
  AiMagic,
  Archive01,
  BookOpen01,
  Database,
  Key01,
  LockPassword,
  PaintBoard,
  Plug02,
  SlidersHorizontal,
  Smartphone,
  Wrench,
  type ArdenIcon
} from "@/components/icons";
import { SurfaceHead } from "@/components/layout/Layout";
import { PaneSplit } from "@/components/layout/PaneSplit";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { PageModal } from "@/components/ui/PageModal";
import { TabPanels } from "@/components/ui/TabPanels";
import { createTabs } from "@/components/ui/Tabs";
import { TabsGroup } from "@/components/ui/TabsGroup";
import { useTabDirection } from "@/components/ui/useTabDirection";
import { AdvancedTab } from "@/features/settings/components/AdvancedTab";
import { AppearanceTab } from "@/features/settings/components/AppearanceTab";
import { ArchiveTab } from "@/features/settings/components/ArchiveTab";
import { ConnectionsTab } from "@/features/settings/components/ConnectionsTab";
import { IphoneTab } from "@/features/settings/components/IphoneTab";
import { ModelsTab } from "@/features/settings/components/ModelsTab";
import { PermissionsTab } from "@/features/settings/components/PermissionsTab";
import { SettingsPage } from "@/features/settings/components/SettingsPage";
import { SkillsTab } from "@/features/settings/components/SkillsTab";
import { StorageTab } from "@/features/settings/components/StorageTab";
import { ToolsTab } from "@/features/settings/components/ToolsTab";
import { UsageTab } from "@/features/settings/components/UsageTab";
import { VaultTab } from "@/features/settings/components/VaultTab";
import { SettingsFocusProvider } from "@/features/settings/lib/settingsFocus";
import { StageGrain } from "@/components/workspace/StageGrain";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { isAppSettingsTab } from "@/lib/navigation/appDestination";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useMirror } from "@/lib/react/useMirror";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import type { SettingsTabId } from "@/stores/pref-types";
import { panelOf } from "@/stores/workspace";

type TabId = SettingsTabId;
type SettingsGroupId = "general" | "intelligence" | "capabilities" | "data";

interface SettingsTab {
  group: SettingsGroupId;
  label: string;
  icon: ArdenIcon;
  Panel: ComponentType;
}

const SETTINGS_GROUPS: ReadonlyArray<readonly [SettingsGroupId, string]> = [
  ["general", "General"],
  ["intelligence", "Intelligence"],
  ["capabilities", "Capabilities"],
  ["data", "Data"]
];

const SETTINGS_TABS: Record<TabId, SettingsTab> = {
  appearance: { group: "general", label: "Appearance", icon: PaintBoard, Panel: AppearanceTab },
  models: { group: "intelligence", label: "Models", icon: AiMagic, Panel: ModelsTab },
  advanced: {
    group: "intelligence",
    label: "Advanced",
    icon: SlidersHorizontal,
    Panel: AdvancedTab
  },
  integrations: {
    group: "capabilities",
    label: "Connections",
    icon: Plug02,
    Panel: ConnectionsTab
  },
  tools: { group: "capabilities", label: "Tools", icon: Wrench, Panel: ToolsTab },
  skills: { group: "capabilities", label: "Skills", icon: BookOpen01, Panel: SkillsTab },
  permissions: { group: "capabilities", label: "Permissions", icon: Key01, Panel: PermissionsTab },
  vault: { group: "capabilities", label: "Vault", icon: LockPassword, Panel: VaultTab },
  iphone: { group: "capabilities", label: "iPhone", icon: Smartphone, Panel: IphoneTab },
  usage: { group: "data", label: "Usage", icon: Activity01, Panel: UsageTab },
  storage: { group: "data", label: "Storage", icon: Database, Panel: StorageTab },
  archive: { group: "data", label: "Archive", icon: Archive01, Panel: ArchiveTab }
};

const TAB_IDS = Object.keys(SETTINGS_TABS) as TabId[];
const SETTINGS_NAV_GROUPS = SETTINGS_GROUPS.map(([id, label]) => ({
  id,
  label,
  tabs: TAB_IDS.filter((tabId) => SETTINGS_TABS[tabId].group === id).map((tabId) => ({
    id: tabId,
    ...SETTINGS_TABS[tabId]
  }))
}));
const SETTINGS_TAB_IDS = SETTINGS_NAV_GROUPS.flatMap((group) => group.tabs.map((tab) => tab.id));

const { Tabs, Tab: TabItem } = createTabs<TabId>();
const LAST_TAB_KEY = "arden.desktop.settings.tab";
const FIRST_RUN_TAB: TabId = "models";

function loadLastTab(): TabId | null {
  const stored = readStoredText(LAST_TAB_KEY) ?? null;
  return stored !== null && Object.hasOwn(SETTINGS_TABS, stored) ? (stored as TabId) : null;
}

export function SettingsModal(): React.JSX.Element {
  const settingsPanel = useStore((s) => panelOf(s.workspace, "settings"));
  const requestedTab = settingsPanel?.tab ?? null;
  const requestedTarget = settingsPanel?.target ?? null;
  const requestedArrival = settingsPanel?.arrival ?? 0;
  const open = settingsPanel !== null;
  const closePanel = useStore((s) => s.closePanel);
  const closeSettings = useCallback(() => closePanel("settings"), [closePanel]);
  const contentRef = useRef<HTMLElement>(null);
  const [contentElement, setContentElement] = useState<HTMLElement | null>(null);
  const bindContentRef = useCallback((node: HTMLElement | null) => {
    contentRef.current = node;
    setContentElement(node);
  }, []);

  const [active, setActive] = useState<TabId>(() => loadLastTab() ?? FIRST_RUN_TAB);
  const [dismissedArrival, setDismissedArrival] = useState(0);
  const [navMenu, setNavMenu] = useState<(ContextMenuPosition & { tab: TabId }) | null>(null);
  const direction = useTabDirection(SETTINGS_TAB_IDS, active);
  const activeTab = SETTINGS_TABS[active];
  const ActivePanel = activeTab.Panel;
  const focusActive = open && requestedArrival > dismissedArrival;
  const activeFocusTarget = focusActive ? requestedTarget : null;
  const activeFocusArrival = focusActive ? requestedArrival : 0;

  const selectTab = useCallback(
    (nextTab: TabId) => {
      setDismissedArrival(requestedArrival);
      setActive(nextTab);
    },
    [requestedArrival]
  );

  useAsyncWork(() => (open ? fetchServerConfig() : undefined), [open]);
  useAfterFrames(() => contentRef.current?.focus(), open ? 1 : null);
  useAfterLayout(() => {
    if (open) setActive(requestedTab ?? loadLastTab() ?? FIRST_RUN_TAB);
    else setDismissedArrival(0);
  }, [open, requestedTab, requestedArrival]);
  useMirror(open ? active : null, (tab) => {
    if (tab !== null) writeStoredText(LAST_TAB_KEY, tab);
  });

  return (
    <PageModal open={open} onClose={closeSettings} ariaLabel="Settings" size="xxl" fullHeight>
      <PaneSplit
        contentRef={bindContentRef}
        ground={<StageGrain centered={false} dimmed />}
        nav={
          <>
            <SurfaceHead title="Settings" row />
            <EdgeScroll look="navigation" data-surface-line="surface">
              <Tabs
                value={active}
                onChange={selectTab}
                variant="sidebar"
                orientation="vertical"
                label="Settings sections"
              >
                {SETTINGS_NAV_GROUPS.map((group) => (
                  <TabsGroup key={group.id} label={group.label}>
                    {group.tabs.map((tab) => {
                      const Icon = tab.icon;
                      return (
                        <TabItem
                          key={tab.id}
                          value={tab.id}
                          onMenu={(at) => setNavMenu({ tab: tab.id, ...at })}
                        >
                          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                            <Icon size={ICON.LG} />
                          </span>
                          <span className="truncate">{tab.label}</span>
                        </TabItem>
                      );
                    })}
                  </TabsGroup>
                ))}
              </Tabs>
            </EdgeScroll>
          </>
        }
      >
        <ContextMenu
          state={navMenu}
          onClose={() => setNavMenu(null)}
          ariaLabel="Settings section actions"
          entries={
            navMenu
              ? [
                  { id: "open-section", label: "Open", run: () => selectTab(navMenu.tab) },
                  ...(isAppSettingsTab(navMenu.tab)
                    ? [
                        { id: "divider:copy", type: "separator" as const },
                        copyLinkEntry({ kind: "settings", tab: navMenu.tab })
                      ]
                    : [])
                ]
              : []
          }
        />

        <SettingsFocusProvider
          container={contentElement}
          open={open}
          tab={active}
          target={activeFocusTarget}
          arrival={activeFocusArrival}
        >
          <TabPanels value={active} direction={direction} axis="y" size="height">
            <SettingsPage title={activeTab.label} onClose={closeSettings}>
              <ActivePanel />
            </SettingsPage>
          </TabPanels>
        </SettingsFocusProvider>
      </PaneSplit>
    </PageModal>
  );
}
