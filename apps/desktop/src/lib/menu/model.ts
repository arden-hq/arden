import type { ComponentType, ReactNode } from "react";

type MenuIcon = ComponentType<{
  size?: number;
  className?: string;
  "aria-hidden"?: boolean;
}>;

export type MenuAction = {
  id: string;
  label: string;
  icon?: MenuIcon | undefined;
  mark?: ReactNode | undefined;
  hint?: string | undefined;
  suffix?: string | undefined;
  tag?: string | undefined;
  run: () => void;
  tone?: "danger" | undefined;
  shortcut?: string | undefined;
  disabled?: boolean | undefined;
  checked?: boolean | undefined;
  keepOpen?: boolean | undefined;
};

export type MenuSubmenu = {
  id: string;
  label: string;
  icon?: MenuIcon | undefined;
  tag?: string | undefined;
  children: readonly MenuAction[];
};

export const MENU_DIVIDER_TYPE = {
  heading: "heading",
  separator: "separator",
  field: "field"
} as const;

export type MenuSeparator = { id: string; type: typeof MENU_DIVIDER_TYPE.separator };

type MenuHeading = { id: string; type: typeof MENU_DIVIDER_TYPE.heading; label: string };

type MenuField = { id: string; type: typeof MENU_DIVIDER_TYPE.field; node: ReactNode };

export type MenuEntry = MenuAction | MenuSubmenu | MenuSeparator | MenuHeading | MenuField;

export type MenuDivider = MenuSeparator | MenuHeading | MenuField;

export function isDivider(entry: MenuEntry): entry is MenuDivider {
  return "type" in entry;
}

export const SEPARATOR: MenuSeparator = { id: "separator", type: "separator" };

const MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to"
]);

export function titleCase(label: string): string {
  return label
    .split(" ")
    .map((word, index) =>
      index > 0 && MINOR_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(" ");
}
