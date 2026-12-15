import {
  APPLE_APP,
  APPLE_APP_MODE,
  APPLE_APPS_STATUS,
  APPLE_FDA_STATUS,
  appleAppSupportsAct,
  type AppleApp,
  type AppleAppMode,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import {
  accountReadyFor,
  type GoogleAccountListWire,
  type GoogleServiceId
} from "@arden-hq/protocol/google";
import {
  MCP_OAUTH_CLIENT,
  MCP_PRESET_AUTH,
  mcpServersState,
  type McpPreset,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import type { ChatEndpointService } from "@arden-hq/protocol/model-endpoints";
import { isServerOfPreset } from "@/actions/mcpSetup";
import type { SystemPermissionId } from "@/lib/desktop/systemPermissions";
import {
  AnthropicMark,
  CustomServerMark,
  GeminiMark,
  LocalServerMark,
  OpenAIMark,
  OpenRouterMark
} from "./ProviderMarks";

export interface ServiceCardMeta {
  readonly service: ChatEndpointService;
  readonly label: string;
  readonly note: string;
  readonly placeholder: string;
  readonly Mark: () => React.JSX.Element;
}

export const SERVICE_CARD_BY_ID: Record<ChatEndpointService, ServiceCardMeta> = {
  openai: {
    service: "openai",
    label: "OpenAI API",
    note: "GPT models",
    placeholder: "sk-…",
    Mark: OpenAIMark
  },
  anthropic: {
    service: "anthropic",
    label: "Anthropic",
    note: "Claude models",
    placeholder: "sk-ant-…",
    Mark: AnthropicMark
  },
  gemini: {
    service: "gemini",
    label: "Gemini",
    note: "Google AI Studio",
    placeholder: "AIza…",
    Mark: GeminiMark
  },
  openrouter: {
    service: "openrouter",
    label: "OpenRouter",
    note: "Any hosted model",
    placeholder: "sk-or-…",
    Mark: OpenRouterMark
  },
  "llama.cpp": {
    service: "llama.cpp",
    label: "llama.cpp",
    note: "Local server",
    placeholder: "http://127.0.0.1:8080/v1",
    Mark: LocalServerMark
  },
  custom: {
    service: "custom",
    label: "Custom",
    note: "OpenAI-compatible endpoint",
    placeholder: "https://…/v1",
    Mark: CustomServerMark
  }
};

export const SERVICE_CARDS: readonly ServiceCardMeta[] = [
  SERVICE_CARD_BY_ID.openai,
  SERVICE_CARD_BY_ID.anthropic,
  SERVICE_CARD_BY_ID.gemini,
  SERVICE_CARD_BY_ID.openrouter,
  SERVICE_CARD_BY_ID["llama.cpp"],
  SERVICE_CARD_BY_ID.custom
];

export interface OnboardingPermissionItem {
  readonly id: SystemPermissionId;
  readonly label: string;
  readonly rebuiltLabel?: string;
  readonly detail: string;
  readonly rebuiltDetail?: string;
  readonly reopenId?: "fullDiskAccess" | "screenRecording";
}

export const ONBOARDING_PERMISSIONS: readonly OnboardingPermissionItem[] = [
  {
    id: "notifications",
    label: "Notifications",
    detail: "Questions and approvals"
  },
  {
    id: "microphone",
    label: "Microphone",
    detail: "Dictation and Aside voice"
  },
  {
    id: "screenRecording",
    label: "Screen Recording",
    rebuiltLabel: "Screen & System Audio Recording",
    detail: "See your screen when you ask",
    reopenId: "screenRecording"
  },
  {
    id: "fullDiskAccess",
    label: "Full Disk Access",
    detail: "Optional for Apple Notes, Messages, and protected folders",
    rebuiltDetail: "Optional for Apple Notes and Messages. macOS asks you to confirm.",
    reopenId: "fullDiskAccess"
  }
];

export interface OnboardingAppleAppItem {
  readonly id: AppleApp;
  readonly label: string;
  readonly detail: string;
}

export const ONBOARDING_APPLE_APPS: readonly OnboardingAppleAppItem[] = [
  { id: APPLE_APP.calendar, label: "Apple Calendar", detail: "Events and schedules" },
  { id: APPLE_APP.reminders, label: "Reminders", detail: "Lists and due dates" },
  { id: APPLE_APP.contacts, label: "Contacts", detail: "People and addresses" },
  { id: APPLE_APP.notes, label: "Notes", detail: "Notes on this Mac" },
  { id: APPLE_APP.messages, label: "Messages", detail: "iMessage history" }
];

const APPLE_FULL_MODES: ReadonlyArray<{ readonly value: AppleAppMode; readonly label: string }> = [
  { value: APPLE_APP_MODE.off, label: "Off" },
  { value: APPLE_APP_MODE.read, label: "Read" },
  { value: APPLE_APP_MODE.act, label: "Read & act" }
];

const APPLE_READ_MODES: ReadonlyArray<{ readonly value: AppleAppMode; readonly label: string }> = [
  { value: APPLE_APP_MODE.off, label: "Off" },
  { value: APPLE_APP_MODE.read, label: "Read" }
];

export function onboardingAppleModeOptions(
  app: AppleApp
): ReadonlyArray<{ readonly value: AppleAppMode; readonly label: string }> {
  return appleAppSupportsAct(app) ? APPLE_FULL_MODES : APPLE_READ_MODES;
}

export function appleAppNeedsFullDiskAccess(
  app: AppleApp,
  state: AppleAppsStateWire | undefined
): boolean {
  if (state === undefined || state.status.kind !== APPLE_APPS_STATUS.ready) return false;
  if (state.modes[app] === APPLE_APP_MODE.off) return false;
  if (app !== APPLE_APP.notes && app !== APPLE_APP.messages) return false;
  const sqlite =
    app === APPLE_APP.notes ? state.status.notes.read_sqlite : state.status.messages.read_sqlite;
  if (sqlite === APPLE_FDA_STATUS.granted) return false;
  if (sqlite === APPLE_FDA_STATUS.denied) return true;
  if (state.status.full_disk_access === APPLE_FDA_STATUS.granted) return false;
  return (
    state.status.full_disk_access === APPLE_FDA_STATUS.denied || sqlite === APPLE_FDA_STATUS.unknown
  );
}

export interface OnboardingGoogleTarget {
  readonly id: GoogleServiceId;
  readonly slug: string;
  readonly label: string;
  readonly detail: string;
}

export const ONBOARDING_GOOGLE_SERVICES: readonly OnboardingGoogleTarget[] = [
  { id: "gmail", slug: "gmail", label: "Gmail", detail: "Mail and drafts" },
  { id: "calendar", slug: "google-calendar", label: "Google Calendar", detail: "Events and dates" },
  { id: "google_drive", slug: "google-drive", label: "Google Drive", detail: "Docs and files" }
];

export interface OnboardingMcpTarget {
  readonly id: McpPresetId;
  readonly slug: string;
  readonly label: string;
  readonly detail: string;
}

export const ONBOARDING_MCP_CONNECTIONS: readonly OnboardingMcpTarget[] = [
  { id: "linear", slug: "linear", label: "Linear", detail: "Issues and cycles" },
  { id: "notion", slug: "notion", label: "Notion", detail: "Pages and wikis" },
  { id: "granola", slug: "granola", label: "Granola", detail: "Meeting notes" },
  { id: "sentry", slug: "sentry", label: "Sentry", detail: "Errors and traces" }
];

export interface OnboardingConnectionsData {
  readonly apple: AppleAppsStateWire | undefined;
  readonly appleError: string | undefined;
  readonly google: GoogleAccountListWire | undefined;
  readonly googleError: string | undefined;
  readonly presets: ReadonlyArray<McpPreset> | undefined;
  readonly servers: ReadonlyArray<McpServer> | undefined;
  readonly mcpError: string | undefined;
}

export function isDynamicOAuthPreset(preset: McpPreset | undefined): boolean {
  return (
    preset !== undefined &&
    preset.auth.type === MCP_PRESET_AUTH.oauth &&
    preset.auth.clientType === MCP_OAUTH_CLIENT.dynamic
  );
}

export function isGoogleServiceConnected(
  id: GoogleServiceId,
  data: OnboardingConnectionsData | undefined
): boolean {
  return data?.google?.accounts.some((account) => accountReadyFor(account, id)) ?? false;
}

export function isMcpTargetConnected(
  id: McpPresetId,
  data: OnboardingConnectionsData | undefined
): boolean {
  if (data === undefined || data.servers === undefined) return false;
  const presetServers = data.servers.filter((server) => isServerOfPreset(server, id));
  return presetServers.length > 0 && mcpServersState(presetServers) === "ready";
}

export function activeAppleAppCount(data: OnboardingConnectionsData | undefined): number {
  if (data?.apple === undefined || data.apple.status.kind !== APPLE_APPS_STATUS.ready) return 0;
  return ONBOARDING_APPLE_APPS.filter((app) => data.apple?.modes[app.id] !== APPLE_APP_MODE.off)
    .length;
}

export function connectedExternalLabels(
  data: OnboardingConnectionsData | undefined
): readonly string[] {
  if (data === undefined) return [];
  const labels: string[] = [];
  for (const service of ONBOARDING_GOOGLE_SERVICES) {
    if (isGoogleServiceConnected(service.id, data)) labels.push(service.label);
  }
  for (const target of ONBOARDING_MCP_CONNECTIONS) {
    if (isMcpTargetConnected(target.id, data)) labels.push(target.label);
  }
  return labels;
}
