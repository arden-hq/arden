import type { PointerEvent } from "react";
import type {
  GuardedFolderStatus,
  ServiceStatus,
  SystemPermissionStatus
} from "../../../electron/ipc-payloads.cjs";
import type { ValueTable } from "@/lib/valueTable";

type Answer<Call extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<Call>>;

export const CARD_PAYMENT_REFUSAL: ValueTable<CardPaymentRefusal> = {
  cancelled: "cancelled",
  tab: "tab",
  noTouchId: "no_touch_id",
  noCard: "no_card",
  shop: "shop",
  amount: "amount",
  noApproval: "no_approval",
  frame: "frame"
};

export const BROWSER_TAB_OWNERSHIP: ValueTable<BrowserTab["ownership"]> = {
  user: "user",
  agent: "agent"
};

export const SERVICE_STATUS: ValueTable<ServiceStatus> = {
  failed: "failed",
  starting: "starting",
  draining: "draining",
  restarting: "restarting",
  ready: "ready",
  stopped: "stopped"
};

export const DOCUMENT_VISIBILITY_STATE: ValueTable<DocumentVisibilityState> = {
  visible: "visible",
  hidden: "hidden"
};

export const NAVIGATION_TIMING_TYPE: ValueTable<NavigationTimingType> = {
  reload: "reload",
  backForward: "back_forward",
  navigate: "navigate"
};

export const CODEX_AUTH_STATE: ValueTable<CodexAuthStatus["state"]> = {
  unavailable: "unavailable",
  connected: "connected",
  disconnected: "disconnected",
  signingIn: "signing_in"
};

export const PROMISE_SETTLED_STATUS: ValueTable<PromiseSettledResult<unknown>["status"]> = {
  rejected: "rejected",
  fulfilled: "fulfilled"
};

export const MUTATION_RECORD_TYPE: ValueTable<MutationRecordType> = {
  attributes: "attributes",
  characterData: "characterData",
  childList: "childList"
};

export const POINTER_TYPE: ValueTable<PointerEvent["pointerType"]> = {
  mouse: "mouse",
  pen: "pen",
  touch: "touch"
};

export const UPDATE_STATE_KIND: ValueTable<UpdateStatus["state"]["kind"]> = {
  ready: "ready",
  error: "error",
  disabled: "disabled",
  idle: "idle",
  available: "available",
  downloading: "downloading",
  current: "current",
  checking: "checking",
  restarting: "restarting"
};

export const UPDATE_ROW_ICON: ValueTable<UpdateStatus["row"]["icon"]> = {
  refresh: "refresh",
  check: "check",
  alert: "alert"
};

export const FILE_ATTACH_KIND: ValueTable<
  Answer<ArdenDesktopSignatures["files"]["attach"]>["kind"]
> = {
  error: "error",
  attached: "attached"
};

export const RECORDING_STATE: ValueTable<RecordingState> = {
  paused: "paused",
  recording: "recording",
  inactive: "inactive"
};

export const ANIMATION_PLAY_STATE: ValueTable<AnimationPlayState> = {
  running: "running",
  finished: "finished",
  paused: "paused",
  idle: "idle"
};

export const MCP_CLIENT_SOURCE: ValueTable<
  Answer<ArdenDesktopSignatures["mcp"]["clientState"]>["source"]
> = {
  arden: "arden",
  custom: "custom",
  missing: "missing"
};

export const GUARDED_FOLDER_STATUS: ValueTable<GuardedFolderStatus> = {
  denied: "denied",
  missing: "missing",
  asking: "asking",
  granted: "granted",
  notDetermined: "notDetermined"
};

export const SYSTEM_PERMISSION_STATUS: ValueTable<SystemPermissionStatus> = {
  unknown: "unknown",
  unavailable: "unavailable",
  denied: "denied",
  granted: "granted",
  notDetermined: "notDetermined"
};

export const VAULT_SHOW_SAVED_KIND: ValueTable<
  Answer<ArdenDesktopSignatures["vault"]["showSaved"]>["kind"]
> = {
  shown: "shown",
  cancelled: "cancelled",
  missing: "missing",
  noTouchId: "no-touch-id"
};

export const VAULT_SAVE_ANSWER = { saved: "saved", exists: "exists" } as const;
export type VaultSaveAnswer = (typeof VAULT_SAVE_ANSWER)[keyof typeof VAULT_SAVE_ANSWER];
