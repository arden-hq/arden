import {
  PaintBoard,
  AiMagic,
  SlidersHorizontal,
  Plug02,
  Wrench,
  BookOpen01,
  Key01,
  LockPassword,
  Smartphone,
  Activity01,
  Database,
  Archive01,
  type ArdenIcon
} from "@/components/icons";
import { AdvancedTab } from "@/features/settings/components/AdvancedTab";
import { AppearanceTab } from "@/features/settings/components/AppearanceTab";
import { ArchiveTab } from "@/features/settings/components/ArchiveTab";
import { ConnectionsTab } from "@/features/settings/components/ConnectionsTab";
import { IphoneTab } from "@/features/settings/components/IphoneTab";
import { ModelsTab } from "@/features/settings/components/ModelsTab";
import { PermissionsTab } from "@/features/settings/components/PermissionsTab";
import { SkillsTab } from "@/features/settings/components/SkillsTab";
import { StorageTab } from "@/features/settings/components/StorageTab";
import { ToolsTab } from "@/features/settings/components/ToolsTab";
import { UsageTab } from "@/features/settings/components/UsageTab";
import { VaultTab } from "@/features/settings/components/VaultTab";
import type { SettingsTabId } from "@/stores/pref-types";
import type { ComponentType } from "react";

export type TabId = SettingsTabId;

const SETTINGS_GROUPS = {
  general: "General",
  intelligence: "Intelligence",
  capabilities: "Capabilities",
  data: "Data"
} as const;

export type SettingsGroupId = keyof typeof SETTINGS_GROUPS;

export interface SettingsTab {
  group: SettingsGroupId;
  label: string;
  icon: ArdenIcon;
  Panel: ComponentType;
}

export const SETTINGS_TABS: Record<TabId, SettingsTab> = {
  appearance: {
    group: "general",
    label: "Appearance",
    icon: PaintBoard,
    Panel: AppearanceTab
  },
  models: {
    group: "intelligence",
    label: "Models",
    icon: AiMagic,
    Panel: ModelsTab
  },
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
  tools: {
    group: "capabilities",
    label: "Tools",
    icon: Wrench,
    Panel: ToolsTab
  },
  skills: {
    group: "capabilities",
    label: "Skills",
    icon: BookOpen01,
    Panel: SkillsTab
  },
  permissions: {
    group: "capabilities",
    label: "Permissions",
    icon: Key01,
    Panel: PermissionsTab
  },
  vault: {
    group: "capabilities",
    label: "Vault",
    icon: LockPassword,
    Panel: VaultTab
  },
  iphone: {
    group: "capabilities",
    label: "iPhone",
    icon: Smartphone,
    Panel: IphoneTab
  },
  usage: {
    group: "data",
    label: "Usage",
    icon: Activity01,
    Panel: UsageTab
  },
  storage: {
    group: "data",
    label: "Storage",
    icon: Database,
    Panel: StorageTab
  },
  archive: {
    group: "data",
    label: "Archive",
    icon: Archive01,
    Panel: ArchiveTab
  }
};

const TAB_IDS = Object.keys(SETTINGS_TABS) as TabId[];

export const SETTINGS_NAV_GROUPS = (Object.keys(SETTINGS_GROUPS) as SettingsGroupId[]).map(
  (group) => ({
    id: group,
    label: SETTINGS_GROUPS[group],
    tabs: TAB_IDS.filter((id) => SETTINGS_TABS[id].group === group).map((id) => ({
      id,
      ...SETTINGS_TABS[id]
    }))
  })
);
