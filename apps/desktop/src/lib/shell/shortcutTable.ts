import { DECISION_WORD } from "@arden-hq/protocol/permissions";

type Modifier = "mod" | "shift" | "alt";

export interface ShortcutBinding {
  readonly key: string;
  readonly code?: string;
  readonly mods: readonly Modifier[];
}

type ShortcutScope = "app" | "page" | "native";

export interface ShortcutEntry {
  readonly id: string;
  readonly label: string;
  readonly group: "Navigate" | "Chat" | "Window" | "Find" | "Memory" | "App";
  readonly bindings: readonly ShortcutBinding[];
  readonly scope: ShortcutScope;
  readonly skipInEditable?: true;
  readonly capture?: true;
  readonly repeat?: true;
  readonly inGoMenu?: true;
  readonly fromBrowserPage?: true;
}

const mod = (key: string, ...rest: Modifier[]): ShortcutBinding => ({
  key,
  mods: ["mod", ...rest]
});

const SPACE_DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export const SHORTCUTS = [
  {
    id: "toggleSidebar",
    label: "Toggle sidebar",
    group: "Window",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("b")]
  },
  {
    id: "newSpace",
    label: "New Space",
    group: "Navigate",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("n")]
  },
  {
    id: "goHome",
    label: "Main",
    group: "Navigate",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("h", "shift")]
  },
  {
    id: "openAutomations",
    label: "Automations",
    group: "Navigate",
    scope: "app",
    inGoMenu: true,
    fromBrowserPage: true,
    bindings: [mod("a", "shift")]
  },
  {
    id: "openMemory",
    label: "Memory",
    group: "Navigate",
    scope: "app",
    inGoMenu: true,
    fromBrowserPage: true,
    bindings: [mod("m", "shift")]
  },
  {
    id: "openSpace",
    label: "Open a Space",
    group: "Navigate",
    scope: "app",
    inGoMenu: true,
    fromBrowserPage: true,
    bindings: SPACE_DIGITS.map((digit) => mod(digit))
  },
  {
    id: "openSettings",
    label: "Settings",
    group: "Navigate",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod(",")]
  },
  {
    id: "historyBack",
    label: "Back",
    group: "Navigate",
    scope: "app",
    repeat: true,
    skipInEditable: true,
    inGoMenu: true,
    fromBrowserPage: true,
    bindings: [mod("[")]
  },
  {
    id: "historyForward",
    label: "Forward",
    group: "Navigate",
    scope: "app",
    repeat: true,
    skipInEditable: true,
    inGoMenu: true,
    fromBrowserPage: true,
    bindings: [mod("]")]
  },
  {
    id: "commandPalette",
    label: "Command palette",
    group: "Window",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("k")]
  },
  {
    id: "shortcutsSheet",
    label: "Keyboard shortcuts",
    group: "Window",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("/")]
  },
  {
    id: "developerPanel",
    label: "Developer panel",
    group: "Window",
    scope: "app",
    capture: true,
    fromBrowserPage: true,
    bindings: [mod("i", "shift")]
  },
  {
    id: "dictate",
    label: "Dictate",
    group: "Chat",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("d")]
  },
  {
    id: "findInAllChats",
    label: "Find in all chats",
    group: "Find",
    scope: "app",
    fromBrowserPage: true,
    bindings: [mod("f", "shift")]
  },
  {
    id: "findInChat",
    label: "Find in this chat",
    group: "Find",
    scope: "page",
    fromBrowserPage: true,
    bindings: [mod("f")]
  },
  {
    id: "findNextInChat",
    label: "Next match",
    group: "Find",
    scope: "page",
    repeat: true,
    fromBrowserPage: true,
    bindings: [mod("g")]
  },
  {
    id: "findPreviousInChat",
    label: "Previous match",
    group: "Find",
    scope: "page",
    repeat: true,
    bindings: [mod("g", "shift")]
  },
  {
    id: "findInAutomations",
    label: "Find an automation",
    group: "Find",
    scope: "page",
    bindings: [mod("f")]
  },
  {
    id: "findInMemory",
    label: "Find in this page",
    group: "Find",
    scope: "page",
    bindings: [mod("f")]
  },
  {
    id: "toggleTerminal",
    label: "Show or hide the terminal",
    group: "Chat",
    scope: "page",
    capture: true,
    bindings: [{ key: "`", code: "Backquote", mods: ["mod"] }]
  },
  { id: "steerRun", label: "Send now", group: "Chat", scope: "page", bindings: [mod("Enter")] },
  {
    id: "saveAutomationInstructions",
    label: "Save",
    group: "App",
    scope: "page",
    bindings: [mod("Enter")]
  },
  {
    id: "approveRequest",
    label: DECISION_WORD.allowOnce,
    group: "Chat",
    scope: "page",
    bindings: [mod("Enter")]
  },
  { id: "sendFeedback", label: "Send", group: "App", scope: "page", bindings: [mod("Enter")] },
  {
    id: "editMemoryPage",
    label: "Edit this page",
    group: "Memory",
    scope: "page",
    bindings: [mod("e")]
  },
  {
    id: "previewMemoryEdit",
    label: "Preview the edit",
    group: "Memory",
    scope: "page",
    bindings: [mod("s")]
  },
  {
    id: "closeMemoryTab",
    label: "Close tab",
    group: "Memory",
    scope: "page",
    bindings: [mod("w")]
  },
  {
    id: "openMemoryPage",
    label: "Open a page",
    group: "Memory",
    scope: "page",
    bindings: [mod("o"), mod("p")]
  },
  {
    id: "answerOption",
    label: "Pick a question’s option",
    group: "Chat",
    scope: "page",
    bindings: SPACE_DIGITS.map((digit) => ({ key: digit, mods: [] }))
  },
  {
    id: "reload",
    label: "Reload",
    group: "App",
    scope: "native",
    bindings: [mod("r")]
  },
  { id: "quit", label: "Quit Arden", group: "App", scope: "native", bindings: [mod("q")] }
] as const satisfies readonly ShortcutEntry[];

export type ShortcutId = (typeof SHORTCUTS)[number]["id"];
