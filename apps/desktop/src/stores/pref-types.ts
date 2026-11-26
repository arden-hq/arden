import type { ApproveChordHint } from "@/domain/approval/approveChordHint";
import type { NotificationLevel } from "@arden-hq/protocol/notifications";
import type { AppSettingsTabId } from "@arden-hq/protocol";

export type SettingsTabId = AppSettingsTabId | "advanced" | "vault";

export type ThemeChoice = "light" | "dark" | "system";

export type LinkOpenBehavior = "system" | "arden";

export type DictationEngine = "chatgpt" | "mac";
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

const READING_TEXT_SIZE_IDS = ["small", "default", "large"] as const;

export type ReadingTextSize = (typeof READING_TEXT_SIZE_IDS)[number];

export function isReadingTextSize(value: unknown): value is ReadingTextSize {
  return typeof value === "string" && (READING_TEXT_SIZE_IDS as readonly string[]).includes(value);
}

const REDUCE_MOTION_IDS = ["system", "reduce"] as const;

export type ReduceMotion = (typeof REDUCE_MOTION_IDS)[number];

export function isReduceMotion(value: unknown): value is ReduceMotion {
  return typeof value === "string" && (REDUCE_MOTION_IDS as readonly string[]).includes(value);
}

const SIDEBAR_SIDES: ReadonlySet<unknown> = new Set(["left", "right"]);

export interface SidebarDock {
  readonly side: "left" | "right";
  readonly y: number;
}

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
  automaticUpdates: boolean;
  showInNotch: boolean;
  onboarding: OnboardingStep;
  approveChordHint: ApproveChordHint;
  imageSites: ReadonlyArray<ImageSite>;
}

export interface ImageSite {
  readonly host: string;
  readonly addedAt: string;
}

export type OnboardingStep = "privacy" | "chatgpt" | "models" | "kickoff" | "done";

export interface MemoryVaultChange {
  paths: string[];
  revision: string | null;
  seq: number | null;
}

export interface SequencedMemoryVaultChange extends MemoryVaultChange {
  seq: number;
}
