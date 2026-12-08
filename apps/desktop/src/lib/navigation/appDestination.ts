import { defaultUrlTransform } from "react-markdown";
import {
  APP_DESTINATION_REF_KIND,
  APP_SETTINGS_TARGET,
  APP_SETTINGS_TARGETS,
  appDestinationBody,
  appDestinationHref,
  isAppDestinationHref,
  isAppSettingsTab,
  isAppSettingsTarget,
  LEGACY_APP_DESTINATION_WORK,
  parseAppDestinationHref,
  resolveSettingsTab,
  resolveSettingsTarget,
  settingsTargetMeta,
  spaceTargetAddress,
  taskTargetAddress,
  taskTargetOf,
  type AppDestinationRef,
  type AppSettingsTargetId,
  type AppSettingsTargetMeta,
  type SpaceTarget,
  type TaskTarget
} from "@arden-hq/protocol/destinations";

export {
  APP_DESTINATION_REF_KIND,
  APP_SETTINGS_TARGET,
  APP_SETTINGS_TARGETS,
  appDestinationBody,
  appDestinationHref,
  isAppDestinationHref,
  isAppSettingsTab,
  isAppSettingsTarget,
  LEGACY_APP_DESTINATION_WORK,
  parseAppDestinationHref,
  resolveSettingsTab,
  resolveSettingsTarget,
  settingsTargetMeta,
  spaceTargetAddress,
  taskTargetAddress,
  taskTargetOf,
  type AppDestinationRef,
  type AppSettingsTargetId,
  type AppSettingsTargetMeta,
  type SpaceTarget,
  type TaskTarget
};

const SCHEME = "arden:";

export const INLINE_ROWS_FENCE = "arden:rows";

export const INLINE_SUMMARY_FENCE = "arden:summary";
export const INLINE_CHART_FENCE = "arden:chart";

export const INLINE_ROWS_MAX_LINES = 50;
const INLINE_ROWS_MAX_BYTES = 4_000;

export type InlineRowRef =
  | {
      readonly kind: "ref";
      readonly href: string;
      readonly destination: AppDestinationRef;
    }
  | { readonly kind: "unreadable"; readonly text: string };

export function parseInlineRows(body: string): readonly InlineRowRef[] | null {
  if (body.length > INLINE_ROWS_MAX_BYTES) return null;
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0 || lines.length > INLINE_ROWS_MAX_LINES) return null;
  return lines.map((text) => {
    const destination = parseAppDestinationHref(text);
    return destination === null
      ? { kind: "unreadable" as const, text }
      : { kind: "ref" as const, href: text, destination };
  });
}

const PLACEHOLDER = /(?:<|%3C)[a-z_][\w.-]*(?:>|%3E)/i;

export function markdownUrlTransform(url: string): string {
  if (PLACEHOLDER.test(url)) return "";
  return url.startsWith(SCHEME) || /^file:/i.test(url) ? url : defaultUrlTransform(url);
}
