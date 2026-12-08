import {
  APP_SETTINGS_TAB,
  APP_SETTINGS_TARGET,
  type AppSettingsTabId,
  type AppSettingsTargetId,
  type AppSettingsTargetMeta
} from "./settings-targets.js"

export {
  APP_SETTINGS_TAB,
  APP_SETTINGS_TARGET,
  type AppSettingsTabId,
  type AppSettingsTargetId,
  type AppSettingsTargetMeta
}

export const SESSION_DESTINATION_TURN = { latest: "latest", turn: "turn" } as const
export const SETTINGS_DESTINATION_TAB = {
  general: "general",
  tab: "tab",
  target: "target"
} as const
export const AUTOMATION_DESTINATION = { list: "list", automation: "automation" } as const
export const MEMORY_DESTINATION = { index: "index", page: "page" } as const

export type SessionDestinationTurn =
  | { readonly kind: typeof SESSION_DESTINATION_TURN.latest }
  | { readonly kind: typeof SESSION_DESTINATION_TURN.turn; readonly turn_id: string }

export type SettingsDestinationTab =
  | { readonly kind: typeof SETTINGS_DESTINATION_TAB.general }
  | { readonly kind: typeof SETTINGS_DESTINATION_TAB.tab; readonly tab_id: AppSettingsTabId }
  | {
      readonly kind: typeof SETTINGS_DESTINATION_TAB.target
      readonly tab_id: AppSettingsTabId
      readonly target_id: AppSettingsTargetId
    }

export type AutomationDestinationTarget =
  | { readonly kind: typeof AUTOMATION_DESTINATION.list }
  | { readonly kind: typeof AUTOMATION_DESTINATION.automation; readonly task_id: string }

export type MemoryDestinationTarget =
  | { readonly kind: typeof MEMORY_DESTINATION.index }
  | { readonly kind: typeof MEMORY_DESTINATION.page; readonly path: string }

export const APP_DESTINATION = {
  home: "home",
  session: "session",
  settings: "settings",
  automation: "automation",
  task: "task",
  memory: "memory",
  space: "space"
} as const

export type AppDestination =
  | { readonly kind: typeof APP_DESTINATION.home }
  | {
      readonly kind: typeof APP_DESTINATION.session
      readonly session_id: string
      readonly turn: SessionDestinationTurn
    }
  | { readonly kind: typeof APP_DESTINATION.settings; readonly tab: SettingsDestinationTab }
  | {
      readonly kind: typeof APP_DESTINATION.automation
      readonly target: AutomationDestinationTarget
    }
  | { readonly kind: typeof APP_DESTINATION.task; readonly item_id: string }
  | { readonly kind: typeof APP_DESTINATION.memory; readonly target: MemoryDestinationTarget }
  | { readonly kind: typeof APP_DESTINATION.space; readonly space_id: string }

export const NAVIGATION_ASKED_BY = { untracked: "untracked", tool_call: "tool_call" } as const
