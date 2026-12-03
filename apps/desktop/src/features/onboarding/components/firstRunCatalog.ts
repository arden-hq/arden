import {
  accountReadyFor,
  type GoogleAccountListWire,
  type GoogleServiceId
} from "@arden-hq/protocol/google";
import {
  mcpServersState,
  type GitHubConnectionState,
  type McpPreset,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import type { ChatEndpointService } from "@arden-hq/protocol/model-endpoints";
import { connectedGitHub, isServerOfPreset } from "@/actions/mcpSetup";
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
    note: "GPT-5 and o-series",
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
  readonly detail: string;
  readonly reopenId?: "fullDiskAccess" | "screenRecording";
}

export const ONBOARDING_PERMISSIONS: readonly OnboardingPermissionItem[] = [
  {
    id: "fullDiskAccess",
    label: "Full Disk Access",
    detail: "Read project files and folders",
    reopenId: "fullDiskAccess"
  },
  {
    id: "screenRecording",
    label: "Screen Recording",
    detail: "See your screen when you ask",
    reopenId: "screenRecording"
  },
  {
    id: "notifications",
    label: "Notifications",
    detail: "Questions and approvals"
  },
  {
    id: "microphone",
    label: "Microphone",
    detail: "Voice notes and dictation"
  }
];

export type OnboardingConnectionTarget =
  | {
      readonly kind: "google";
      readonly id: GoogleServiceId;
      readonly slug: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "mcp";
      readonly id: McpPresetId;
      readonly slug: string;
      readonly label: string;
      readonly detail: string;
    };

export const ONBOARDING_CONNECTIONS: readonly OnboardingConnectionTarget[] = [
  { kind: "google", id: "gmail", slug: "gmail", label: "Gmail", detail: "Mail and drafts" },
  {
    kind: "google",
    id: "calendar",
    slug: "google-calendar",
    label: "Calendar",
    detail: "Events and dates"
  },
  {
    kind: "google",
    id: "google_drive",
    slug: "google-drive",
    label: "Drive",
    detail: "Docs and files"
  },
  { kind: "mcp", id: "github", slug: "github", label: "GitHub", detail: "Repos and PRs" },
  { kind: "mcp", id: "linear", slug: "linear", label: "Linear", detail: "Issues and cycles" },
  { kind: "mcp", id: "notion", slug: "notion", label: "Notion", detail: "Pages and wikis" }
];

export interface OnboardingConnectionsData {
  readonly google: GoogleAccountListWire | undefined;
  readonly presets: ReadonlyArray<McpPreset> | undefined;
  readonly servers: ReadonlyArray<McpServer> | undefined;
  readonly github: GitHubConnectionState | undefined;
}

export function isOnboardingConnectionAdded(
  item: OnboardingConnectionTarget,
  data: OnboardingConnectionsData | undefined
): boolean {
  if (data === undefined) return false;
  if (item.kind === "google") {
    return data.google?.accounts.some((account) => accountReadyFor(account, item.id)) ?? false;
  }
  const presetServers = (data.servers ?? []).filter((server) => isServerOfPreset(server, item.id));
  if (item.id === "github") {
    return (
      data.github !== undefined &&
      connectedGitHub(data.github) !== undefined &&
      presetServers.some((server) => mcpServersState([server]) === "ready")
    );
  }
  if (presetServers.length === 0) return false;
  return mcpServersState(presetServers) === "ready";
}
