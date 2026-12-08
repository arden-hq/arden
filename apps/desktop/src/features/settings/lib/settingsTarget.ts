import type { AppleApp } from "@arden-hq/protocol/apple-apps";
import type { GoogleServiceId } from "@arden-hq/protocol/google";
import type { McpPresetId } from "@arden-hq/protocol/mcp";
import type { SignalConnectionId } from "@arden-hq/protocol/signals";
import type { AppSettingsTargetId } from "@/lib/navigation/appDestination";

export type ConnectionsView =
  | { readonly kind: "list" }
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly name: string }
  | { readonly kind: "google"; readonly service: GoogleServiceId }
  | { readonly kind: "googleClient" }
  | { readonly kind: "preset"; readonly id: McpPresetId };

const CONNECTIONS_VIEW_BY_TARGET: Readonly<Partial<Record<AppSettingsTargetId, ConnectionsView>>> =
  {
    gmail: { kind: "google", service: "gmail" },
    "gmail-events": { kind: "google", service: "gmail" },
    "google-calendar": { kind: "google", service: "calendar" },
    "google-calendar-events": { kind: "google", service: "calendar" },
    "google-drive": { kind: "google", service: "google_drive" },
    "google-client": { kind: "googleClient" },
    "apple-apps": { kind: "list" },
    "apple-calendar": { kind: "list" },
    "apple-reminders": { kind: "list" },
    "apple-contacts": { kind: "list" },
    "apple-notes": { kind: "list" },
    "apple-messages": { kind: "list" },
    "apple-messages-events": { kind: "list" },
    github: { kind: "preset", id: "github" },
    "github-events": { kind: "preset", id: "github" },
    gitlab: { kind: "preset", id: "gitlab" },
    "gitlab-events": { kind: "preset", id: "gitlab" },
    linear: { kind: "preset", id: "linear" },
    "linear-events": { kind: "preset", id: "linear" },
    sentry: { kind: "preset", id: "sentry" },
    "sentry-events": { kind: "preset", id: "sentry" },
    vercel: { kind: "preset", id: "vercel" },
    "vercel-events": { kind: "preset", id: "vercel" },
    stripe: { kind: "preset", id: "stripe" },
    "stripe-events": { kind: "preset", id: "stripe" },
    slack: { kind: "preset", id: "slack" },
    notion: { kind: "preset", id: "notion" },
    cloudflare: { kind: "preset", id: "cloudflare" },
    posthog: { kind: "preset", id: "posthog" },
    supabase: { kind: "preset", id: "supabase" },
    granola: { kind: "preset", id: "granola" },
    "add-connection": { kind: "add" }
  };

export const GOOGLE_SERVICE_ANCHOR: Readonly<Record<GoogleServiceId, AppSettingsTargetId>> = {
  gmail: "gmail",
  calendar: "google-calendar",
  google_drive: "google-drive"
};

export const APPLE_APP_ANCHOR: Readonly<Record<AppleApp, AppSettingsTargetId>> = {
  calendar: "apple-calendar",
  reminders: "apple-reminders",
  contacts: "apple-contacts",
  notes: "apple-notes",
  messages: "apple-messages"
};

export const MCP_PRESET_ANCHOR: Readonly<Record<McpPresetId, AppSettingsTargetId>> = {
  cloudflare: "cloudflare",
  github: "github",
  gitlab: "gitlab",
  granola: "granola",
  linear: "linear",
  notion: "notion",
  posthog: "posthog",
  sentry: "sentry",
  slack: "slack",
  stripe: "stripe",
  supabase: "supabase",
  vercel: "vercel"
};

export const CONNECTION_EVENTS_ANCHOR: Readonly<Record<SignalConnectionId, AppSettingsTargetId>> = {
  gmail: "gmail-events",
  calendar: "google-calendar-events",
  github: "github-events",
  gitlab: "gitlab-events",
  linear: "linear-events",
  sentry: "sentry-events",
  vercel: "vercel-events",
  stripe: "stripe-events",
  apple_messages: "apple-messages-events"
};

const FALLBACK_ANCHOR_BY_TARGET: Readonly<
  Partial<Record<AppSettingsTargetId, AppSettingsTargetId>>
> = {
  "gmail-events": "gmail",
  "google-calendar-events": "google-calendar",
  "github-events": "github",
  "gitlab-events": "gitlab",
  "linear-events": "linear",
  "sentry-events": "sentry",
  "vercel-events": "vercel",
  "stripe-events": "stripe",
  "apple-messages-events": "apple-messages"
};

export function connectionsViewForTarget(
  target: AppSettingsTargetId | null
): ConnectionsView | null {
  if (target === null) return null;
  return CONNECTIONS_VIEW_BY_TARGET[target] ?? null;
}

export function fallbackAnchorForTarget(target: AppSettingsTargetId): AppSettingsTargetId | null {
  return FALLBACK_ANCHOR_BY_TARGET[target] ?? null;
}
