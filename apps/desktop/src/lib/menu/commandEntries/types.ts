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

type CommandEntrySection =
  | "suggested"
  | "open"
  | "space"
  | "automation"
  | "session"
  | "provider"
  | "model"
  | "appearance"
  | "system";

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
  "suggested",
  "open",
  "space",
  "automation",
  "appearance",
  "provider",
  "model",
  "session",
  "system"
];
