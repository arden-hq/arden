import type { ApproveChordHint } from "@/domain/approval/approveChordHint";
import type { NotificationLevel } from "@arden-hq/protocol/notifications";
import type { AppSettingsTabId } from "@arden-hq/protocol";
import { REDUCE_MOTION_PREF, type ReduceMotionPref } from "@/lib/motion/reduceMotion";

export type SettingsTabId = AppSettingsTabId | "advanced" | "vault";

export const THEME_CHOICE = { light: "light", dark: "dark", system: "system" } as const;
export type ThemeChoice = (typeof THEME_CHOICE)[keyof typeof THEME_CHOICE];

export const LINK_OPEN_BEHAVIOR = { system: "system", arden: "arden" } as const;
export type LinkOpenBehavior = (typeof LINK_OPEN_BEHAVIOR)[keyof typeof LINK_OPEN_BEHAVIOR];

export const DICTATION_ENGINE = { chatgpt: "chatgpt", openai: "openai", mac: "mac" } as const;
export type DictationEngine = (typeof DICTATION_ENGINE)[keyof typeof DICTATION_ENGINE];
export type { NotificationLevel };

const CORNER_PROFILE_IDS = ["round", "square"] as const;

export type CornerProfile = (typeof CORNER_PROFILE_IDS)[number];

export function isCornerProfile(value: unknown): value is CornerProfile {
  return typeof value === "string" && (CORNER_PROFILE_IDS as readonly string[]).includes(value);
}

const READING_WIDTH_IDS = ["narrow", "default", "roomy", "wider", "wide"] as const;

export type ReadingWidth = (typeof READING_WIDTH_IDS)[number];

export function isReadingWidth(value: unknown): value is ReadingWidth {
  return typeof value === "string" && (READING_WIDTH_IDS as readonly string[]).includes(value);
}

export const READING_TEXT_SIZE = { small: "small", default: "default", large: "large" } as const;

export type ReadingTextSize = (typeof READING_TEXT_SIZE)[keyof typeof READING_TEXT_SIZE];

const READING_TEXT_SIZE_IDS: readonly ReadingTextSize[] = Object.values(READING_TEXT_SIZE);

export function isReadingTextSize(value: unknown): value is ReadingTextSize {
  return typeof value === "string" && (READING_TEXT_SIZE_IDS as readonly string[]).includes(value);
}

const REDUCE_MOTION_IDS: readonly ReduceMotion[] = Object.values(REDUCE_MOTION_PREF);

export type ReduceMotion = ReduceMotionPref;

export function isReduceMotion(value: unknown): value is ReduceMotion {
  return typeof value === "string" && (REDUCE_MOTION_IDS as readonly string[]).includes(value);
}

const SIDEBAR_SIDES: ReadonlySet<unknown> = new Set(["left", "right"]);

export interface SidebarDock {
  readonly side: SidebarDockSide;
  readonly y: number;
}

export const SIDEBAR_DOCK_SIDE = { left: "left", right: "right" } as const;
type SidebarDockSide = (typeof SIDEBAR_DOCK_SIDE)[keyof typeof SIDEBAR_DOCK_SIDE];

export function isSidebarDock(value: unknown): value is SidebarDock {
  if (typeof value !== "object" || value === null) return false;
  const side: unknown = Reflect.get(value, "side");
  const y: unknown = Reflect.get(value, "y");
  return SIDEBAR_SIDES.has(side) && typeof y === "number" && Number.isFinite(y);
}

export interface Prefs {
  theme: ThemeChoice;
  accent: string;
  cornerProfile: CornerProfile;
  readingWidth: ReadingWidth;
  reduceMotion: ReduceMotion;
  readingTextSize: ReadingTextSize;
  pinnedSessionIds: string[];
  lastSpaceKey: string | null;
  collapsedGroupKeys: string[];
  sidebarHidden: boolean;
  sidebarDock: SidebarDock;
  sidebarWidth: number;
  browserPaneWidth: number;
  browserAutoScale: boolean;
  notificationLevel: NotificationLevel;
  dictationEngine: DictationEngine;
  linkOpenBehavior: LinkOpenBehavior;
  browserPreviewPosition: { x: number; y: number } | null;
  quickCaptureShortcut: string;
  handCaptureShortcut: string;
  asideChord: AsideChord;
  asideLanguage: AsideLanguage;
  automaticUpdates: boolean;
  haptics: boolean;
  onboarding: OnboardingStep;
  approveChordHint: ApproveChordHint;
  imageSites: ReadonlyArray<ImageSite>;
}

export const ASIDE_CHORD = {
  optCmd: "opt-cmd",
  bothCommand: "both-command",
  ctrlOpt: "ctrl-opt"
} as const;
export type AsideChord = (typeof ASIDE_CHORD)[keyof typeof ASIDE_CHORD];

export const ASIDE_CHORD_LABEL: Readonly<Record<AsideChord, string>> = {
  "opt-cmd": "⌥⌘",
  "both-command": "Both ⌘",
  "ctrl-opt": "⌃⌥"
};

export const ASIDE_LANGUAGE = {
  auto: "auto",
  en: "en",
  ru: "ru",
  enRu: "en-ru"
} as const;
export type AsideLanguage = (typeof ASIDE_LANGUAGE)[keyof typeof ASIDE_LANGUAGE];

export interface ImageSite {
  readonly host: string;
  readonly addedAt: string;
}

export const ONBOARDING_STEP = {
  privacy: "privacy",
  chatgpt: "chatgpt",
  models: "models",
  kickoff: "kickoff",
  done: "done"
} as const;
export type OnboardingStep = (typeof ONBOARDING_STEP)[keyof typeof ONBOARDING_STEP];

export interface MemoryVaultChange {
  paths: string[];
  revision: string | null;
  seq: number | null;
}

export interface SequencedMemoryVaultChange extends MemoryVaultChange {
  seq: number;
}
