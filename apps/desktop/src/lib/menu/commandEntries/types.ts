import type { ArdenIcon } from "@/components/icons";

export interface CommandEntry {
  id: string;
  section: CommandEntrySection;
  label: string;
  hint?: string | undefined;
  shortcut?: string | undefined;
  icon: ArdenIcon;
  space?: string | undefined;
  run?: (() => void | Promise<void>) | undefined;
  children?: (() => CommandView) | undefined;
  search: string;
}

export const COMMAND_ENTRY_SECTION = {
  suggested: "suggested",
  open: "open",
  space: "space",
  automation: "automation",
  session: "session",
  provider: "provider",
  model: "model",
  appearance: "appearance",
  system: "system"
} as const;
type CommandEntrySection = (typeof COMMAND_ENTRY_SECTION)[keyof typeof COMMAND_ENTRY_SECTION];

export interface CommandView {
  placeholder: string;
  entries: CommandEntry[];
}

export interface Crumb {
  id: string;
  label: string;
}

export const SECTION_LABEL: Record<CommandEntry["section"], string> = {
  suggested: "Suggested",
  open: "Navigation",
  space: "Spaces",
  automation: "Automations",
  appearance: "Appearance",
  session: "Chats",
  system: "System",
  provider: "Providers",
  model: "Models"
};

export const SECTION_ORDER: CommandEntry["section"][] = [
  COMMAND_ENTRY_SECTION.suggested,
  COMMAND_ENTRY_SECTION.open,
  COMMAND_ENTRY_SECTION.space,
  COMMAND_ENTRY_SECTION.automation,
  COMMAND_ENTRY_SECTION.appearance,
  COMMAND_ENTRY_SECTION.provider,
  COMMAND_ENTRY_SECTION.model,
  COMMAND_ENTRY_SECTION.session,
  COMMAND_ENTRY_SECTION.system
];
