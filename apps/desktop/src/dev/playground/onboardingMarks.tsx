import type { ReactNode } from "react";
import { Globe, Layers, Monitor } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export type ProviderId =
  | "chatgpt"
  | "openai"
  | "anthropic"
  | "gemini"
  | "openrouter"
  | "llamacpp"
  | "custom";
export type ListedProvider = Exclude<ProviderId, "chatgpt">;
export type FieldKind = "key" | "address";

export interface ProviderMeta {
  readonly label: string;
  readonly note: string;
  readonly field: FieldKind;
  readonly placeholder: string;
  readonly Mark: () => React.JSX.Element;
}

function BrandSvg({
  size = ICON.SM,
  viewBox = "0 0 24 24",
  children
}: {
  readonly size?: number;
  readonly viewBox?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <svg
      viewBox={viewBox}
      width={size}
      height={size}
      className="block shrink-0"
      style={{ fill: "currentColor" }}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function OpenAIMark(): React.JSX.Element {
  return (
    <BrandSvg size={ICON.MD}>
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
    </BrandSvg>
  );
}

function AnthropicMark(): React.JSX.Element {
  return (
    <BrandSvg>
      <path d="M17.304 3.541h-3.672l6.696 16.918H24Zm-10.608 0L0 20.459h3.744l1.369-3.553h7.005l1.369 3.553h3.744L10.536 3.541Zm-.371 10.223 2.291-5.946 2.292 5.946Z" />
    </BrandSvg>
  );
}

function GeminiMark(): React.JSX.Element {
  return (
    <BrandSvg>
      <path d="M12 1.5c.6 5.4 5.1 9.9 10.5 10.5-5.4.6-9.9 5.1-10.5 10.5-.6-5.4-5.1-9.9-10.5-10.5C6.9 11.4 11.4 6.9 12 1.5Z" />
    </BrandSvg>
  );
}

function OpenRouterMark(): React.JSX.Element {
  return <Layers size={ICON.SM} />;
}

function LocalServerMark(): React.JSX.Element {
  return <Monitor size={ICON.SM} />;
}

function CustomServerMark(): React.JSX.Element {
  return <Globe size={ICON.SM} />;
}

export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  chatgpt: {
    label: "ChatGPT",
    note: "Your ChatGPT plan",
    field: "key",
    placeholder: "",
    Mark: OpenAIMark
  },
  openai: {
    label: "OpenAI API",
    note: "GPT-5 and o-series",
    field: "key",
    placeholder: "sk-…",
    Mark: OpenAIMark
  },
  anthropic: {
    label: "Anthropic",
    note: "Claude models",
    field: "key",
    placeholder: "sk-ant-…",
    Mark: AnthropicMark
  },
  gemini: {
    label: "Gemini",
    note: "Google AI Studio",
    field: "key",
    placeholder: "AIza…",
    Mark: GeminiMark
  },
  openrouter: {
    label: "OpenRouter",
    note: "Any hosted model",
    field: "key",
    placeholder: "sk-or-…",
    Mark: OpenRouterMark
  },
  llamacpp: {
    label: "llama.cpp",
    note: "Local server",
    field: "address",
    placeholder: "http://127.0.0.1:8080/v1",
    Mark: LocalServerMark
  },
  custom: {
    label: "Custom",
    note: "OpenAI-compatible endpoint",
    field: "address",
    placeholder: "https://…",
    Mark: CustomServerMark
  }
};

export const LISTED: readonly ListedProvider[] = [
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "llamacpp",
  "custom"
];

export const FIELD_LABEL: Record<FieldKind, string> = { key: "API key", address: "Server address" };
export const MODEL_COUNT = 8;

export type MacPermissionId = "fullDisk" | "screen" | "notifications" | "microphone";
export type MacPermissionState = "idle" | "needs_restart" | "allowed";

export interface MacPermissionItem {
  readonly id: MacPermissionId;
  readonly label: string;
  readonly detail: string;
  readonly requiresRestart?: boolean;
}

export const MAC_PERMISSIONS: readonly MacPermissionItem[] = [
  {
    id: "fullDisk",
    label: "Full Disk Access",
    detail: "Read project files and folders",
    requiresRestart: true
  },
  {
    id: "screen",
    label: "Screen Recording",
    detail: "See your screen when you ask",
    requiresRestart: true
  },
  { id: "notifications", label: "Notifications", detail: "Questions and approvals" },
  { id: "microphone", label: "Microphone", detail: "Voice notes and dictation" }
];

export type ConnectionId = "gmail" | "calendar" | "drive" | "github" | "linear" | "notion";

export interface ConnectionItem {
  readonly id: ConnectionId;
  readonly slug: string;
  readonly label: string;
  readonly detail: string;
}

export const CONNECTIONS: readonly ConnectionItem[] = [
  { id: "gmail", slug: "gmail", label: "Gmail", detail: "Mail and drafts" },
  { id: "calendar", slug: "google-calendar", label: "Calendar", detail: "Events and dates" },
  { id: "drive", slug: "google-drive", label: "Drive", detail: "Docs and files" },
  { id: "github", slug: "github", label: "GitHub", detail: "Repos and PRs" },
  { id: "linear", slug: "linear", label: "Linear", detail: "Issues and cycles" },
  { id: "notion", slug: "notion", label: "Notion", detail: "Pages and wikis" }
];
