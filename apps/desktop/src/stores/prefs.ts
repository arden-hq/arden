import type { ValueTable } from "@/lib/valueTable";
import { isApprovalMode, type ApprovalMode } from "@arden-hq/protocol/permissions";
import { isStoredAbsent, readStored, writeStored } from "@/lib/data/storage";
import {
  isCornerProfile,
  isReadingTextSize,
  isReduceMotion,
  isReadingWidth,
  isSidebarDock,
  DICTATION_ENGINE,
  LINK_OPEN_BEHAVIOR,
  ONBOARDING_STEP,
  THEME_CHOICE,
  type ImageSite,
  type DictationEngine,
  type LinkOpenBehavior,
  type OnboardingStep,
  type Prefs,
  type SidebarDock
} from "@/stores/pref-types";
import { type NotificationLevel } from "@/stores/pref-types";
import { DEFAULT_ACCENT } from "@/lib/theme/palettes";
import { NOTIFICATION_LEVEL } from "@/lib/protocolValues/notifications";
import type { StoreApi } from "zustand";
import { isRecord } from "@arden-hq/std/json";
import { INITIAL_APPROVE_CHORD_HINT, isApproveChordHint } from "@/domain/approval/approveChordHint";

const KEY: ValueTable<keyof Prefs> = {
  onboarding: "onboarding",
  reduceMotion: "reduceMotion",
  accent: "accent",
  sidebarWidth: "sidebarWidth",
  browserPaneWidth: "browserPaneWidth",
  theme: "theme",
  cornerProfile: "cornerProfile",
  readingWidth: "readingWidth",
  readingTextSize: "readingTextSize",
  linkOpenBehavior: "linkOpenBehavior",
  quickCaptureShortcut: "quickCaptureShortcut",
  handCaptureShortcut: "handCaptureShortcut",
  notificationLevel: "notificationLevel",
  dictationEngine: "dictationEngine",
  automaticUpdates: "automaticUpdates",
  pinnedSessionIds: "pinnedSessionIds",
  lastSpaceKey: "lastSpaceKey",
  collapsedGroupKeys: "collapsedGroupKeys",
  sidebarHidden: "sidebarHidden",
  sidebarDock: "sidebarDock",
  browserAutoScale: "browserAutoScale",
  browserPreviewPosition: "browserPreviewPosition",
  showInNotch: "showInNotch",
  approveChordHint: "approveChordHint",
  imageSites: "imageSites"
};

export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 380;
export const SIDEBAR_SNAP_POINTS = [220, 244, 288, 320] as const;
export const SIDEBAR_SNAP_THRESHOLD_PX = 12;
const DEFAULT_SIDEBAR_DOCK: SidebarDock = { side: "left", y: 48 };

export const RIGHT_PANEL_SNAP_THRESHOLD_PX = 12;

const BROWSER_PANE_DEFAULT_WIDTH = 520;
export const BROWSER_PANE_MIN_WIDTH = 320;
export const BROWSER_PANE_MAX_WIDTH = 960;
export const BROWSER_PANE_SNAP_POINTS = [420, 520, 640, 800] as const;

const DEFAULT_QUICK_CAPTURE_SHORTCUT = "CommandOrControl+Shift+Space";
export const HAND_CAPTURE_BOTH_COMMAND = "Shift+BothCommand";

const PREFS_KEY = "arden.desktop.prefs";
const PREFS_VERSION = 15;

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  accent: DEFAULT_ACCENT,
  cornerProfile: "round",
  readingWidth: "default",
  readingTextSize: "default",
  reduceMotion: "system",
  pinnedSessionIds: [],
  lastSpaceKey: null,
  collapsedGroupKeys: [],
  sidebarHidden: false,
  sidebarDock: DEFAULT_SIDEBAR_DOCK,
  sidebarWidth: 288,
  browserPaneWidth: BROWSER_PANE_DEFAULT_WIDTH,
  browserAutoScale: false,
  linkOpenBehavior: "system",
  browserPreviewPosition: null,
  quickCaptureShortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT,
  handCaptureShortcut: HAND_CAPTURE_BOTH_COMMAND,
  automaticUpdates: true,
  showInNotch: false,
  notificationLevel: "needs_you",
  dictationEngine: "chatgpt",
  onboarding: "done",
  approveChordHint: INITIAL_APPROVE_CHORD_HINT,
  imageSites: []
};

const FIRST_RUN_PREFS: Prefs = {
  ...DEFAULT_PREFS,
  onboarding: "privacy"
};

const LEGACY_PREF_VALUE: { readonly squircle: "squircle"; readonly space: "space" } = {
  squircle: "squircle",
  space: "space"
};

const ONBOARDING_STEPS: ReadonlySet<unknown> = new Set(Object.values(ONBOARDING_STEP));
const LINK_OPEN_BEHAVIORS: ReadonlySet<unknown> = new Set(Object.values(LINK_OPEN_BEHAVIOR));
const NOTIFICATION_LEVELS: ReadonlySet<unknown> = new Set(Object.values(NOTIFICATION_LEVEL));
const DICTATION_ENGINES: ReadonlySet<unknown> = new Set(Object.values(DICTATION_ENGINE));

const isOnboardingStep = (value: unknown): value is OnboardingStep => ONBOARDING_STEPS.has(value);

const isLinkOpenBehavior = (value: unknown): value is LinkOpenBehavior =>
  LINK_OPEN_BEHAVIORS.has(value);

function onboardingStepOf(value: unknown): OnboardingStep {
  if (value === LEGACY_PREF_VALUE.space) return "kickoff";
  return isOnboardingStep(value) ? value : "done";
}

function decodePrefs(value: unknown): Prefs | undefined {
  if (!isRecord(value) || value.prefsVersion !== PREFS_VERSION) return undefined;
  const cornerProfile =
    value.cornerProfile === LEGACY_PREF_VALUE.squircle ? "round" : value.cornerProfile;
  if (
    !["light", "dark", "system"].includes(String(value.theme)) ||
    typeof value.accent !== "string" ||
    !isCornerProfile(cornerProfile) ||
    !isReadingWidth(value.readingWidth) ||
    !Array.isArray(value.pinnedSessionIds) ||
    !value.pinnedSessionIds.every((id) => typeof id === "string") ||
    typeof value.sidebarHidden !== "boolean" ||
    typeof value.sidebarWidth !== "number" ||
    typeof value.browserPaneWidth !== "number" ||
    typeof value.browserAutoScale !== "boolean" ||
    !isLinkOpenBehavior(value.linkOpenBehavior) ||
    !isBrowserPreviewPosition(value.browserPreviewPosition) ||
    typeof value.quickCaptureShortcut !== "string"
  )
    return undefined;
  return {
    theme:
      value.theme === THEME_CHOICE.light || value.theme === THEME_CHOICE.dark
        ? value.theme
        : "system",
    accent: value.accent,
    cornerProfile,
    readingWidth: value.readingWidth,
    readingTextSize: isReadingTextSize(value.readingTextSize) ? value.readingTextSize : "default",
    reduceMotion: isReduceMotion(value.reduceMotion) ? value.reduceMotion : "system",
    pinnedSessionIds: value.pinnedSessionIds,
    lastSpaceKey: typeof value.lastSpaceKey === "string" ? value.lastSpaceKey : null,
    collapsedGroupKeys: Array.isArray(value.collapsedGroupKeys)
      ? value.collapsedGroupKeys.filter((key): key is string => typeof key === "string")
      : [],
    sidebarHidden: value.sidebarHidden,
    sidebarDock: isSidebarDock(value.sidebarDock) ? value.sidebarDock : DEFAULT_SIDEBAR_DOCK,
    sidebarWidth: value.sidebarWidth,
    browserPaneWidth: value.browserPaneWidth,
    browserAutoScale: value.browserAutoScale,
    linkOpenBehavior: value.linkOpenBehavior,
    browserPreviewPosition: value.browserPreviewPosition,
    quickCaptureShortcut: value.quickCaptureShortcut,
    handCaptureShortcut:
      typeof value.handCaptureShortcut === "string"
        ? value.handCaptureShortcut
        : HAND_CAPTURE_BOTH_COMMAND,
    automaticUpdates: value.automaticUpdates !== false,
    showInNotch: value.showInNotch === true,
    notificationLevel: isNotificationLevel(value.notificationLevel)
      ? value.notificationLevel
      : "needs_you",
    dictationEngine: isDictationEngine(value.dictationEngine) ? value.dictationEngine : "chatgpt",
    onboarding: onboardingStepOf(value.onboarding),
    approveChordHint: isApproveChordHint(value.approveChordHint)
      ? value.approveChordHint
      : INITIAL_APPROVE_CHORD_HINT,
    imageSites: Array.isArray(value.imageSites) ? value.imageSites.filter(isImageSite) : []
  };
}

function isImageSite(value: unknown): value is ImageSite {
  return isRecord(value) && typeof value.host === "string" && typeof value.addedAt === "string";
}

function isNotificationLevel(value: unknown): value is NotificationLevel {
  return NOTIFICATION_LEVELS.has(value);
}

function isDictationEngine(value: unknown): value is DictationEngine {
  return DICTATION_ENGINES.has(value);
}

function isBrowserPreviewPosition(value: unknown): value is { x: number; y: number } | null {
  return (
    value === null ||
    (isRecord(value) &&
      typeof value.x === "number" &&
      Number.isFinite(value.x) &&
      typeof value.y === "number" &&
      Number.isFinite(value.y))
  );
}

export function isValidPrefValue(key: keyof Prefs, value: unknown): boolean {
  if (key === KEY.readingWidth) return isReadingWidth(value);
  if (key === KEY.readingTextSize) return isReadingTextSize(value);
  if (key === KEY.reduceMotion) return isReduceMotion(value);
  if (key === KEY.cornerProfile) return isCornerProfile(value);
  if (key === KEY.linkOpenBehavior) return isLinkOpenBehavior(value);
  if (key === KEY.onboarding) return isOnboardingStep(value);
  if (key === KEY.notificationLevel) return isNotificationLevel(value);
  if (key === KEY.dictationEngine) return isDictationEngine(value);
  if (key === KEY.approveChordHint) return isApproveChordHint(value);
  if (key === KEY.imageSites) return Array.isArray(value) && value.every(isImageSite);
  if (key === KEY.sidebarDock) return isSidebarDock(value);
  if (key === KEY.lastSpaceKey) return value === null || typeof value === "string";
  if (key === KEY.collapsedGroupKeys)
    return Array.isArray(value) && value.every((key) => typeof key === "string");
  if (key === KEY.browserPreviewPosition) {
    return (
      value === null || (isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y))
    );
  }
  return true;
}

export function legacyApprovalMode(): ApprovalMode | undefined {
  const stored = readStored(PREFS_KEY, (value) => value);
  return isRecord(stored) && isApprovalMode(stored.approvalMode) ? stored.approvalMode : undefined;
}

export function loadPrefs(): Prefs {
  if (isStoredAbsent(PREFS_KEY)) return FIRST_RUN_PREFS;
  return readStored(PREFS_KEY, decodePrefs) ?? DEFAULT_PREFS;
}

function storedPrefs(prefs: Prefs): object {
  const current = decodePrefs({ ...prefs, prefsVersion: PREFS_VERSION }) ?? DEFAULT_PREFS;
  return { ...current, prefsVersion: PREFS_VERSION };
}

export function persistPrefs(prefs: Prefs, { handedOver = false } = {}): void {
  const legacy = handedOver ? undefined : legacyApprovalMode();
  const next =
    legacy === undefined ? storedPrefs(prefs) : { ...storedPrefs(prefs), approvalMode: legacy };
  const stored = readStored(PREFS_KEY, (value) => value);
  if (JSON.stringify(stored) !== JSON.stringify(next)) writeStored(PREFS_KEY, next);
}

export function subscribePrefsPersistence<T extends { readonly prefs: Prefs }>(
  store: Pick<StoreApi<T>, "subscribe">
): () => void {
  return store.subscribe((state, previous) => {
    if (state.prefs !== previous.prefs) persistPrefs(state.prefs);
  });
}
