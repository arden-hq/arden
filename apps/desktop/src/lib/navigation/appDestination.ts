import { defaultUrlTransform } from "react-markdown";
import type { AppSettingsTabId } from "@arden-hq/protocol";

export type AppDestinationRef =
  | { readonly kind: "home" }
  | { readonly kind: "space"; readonly space_id: string }
  | { readonly kind: "automation"; readonly automation_ref: string | undefined }
  | { readonly kind: "task"; readonly item_id: string }
  | { readonly kind: "task_file"; readonly item_id: string; readonly attachment_id: number }
  | { readonly kind: "session"; readonly session_ref: string; readonly turn_id?: string }
  | { readonly kind: "memory"; readonly path: string | undefined }
  | { readonly kind: "settings"; readonly tab: AppSettingsTabId | undefined };

const SCHEME = "arden:";

const LINKABLE_SETTINGS_TABS: Record<AppSettingsTabId, true> = {
  integrations: true,
  models: true,
  usage: true,
  tools: true,
  skills: true,
  recipes: true,
  permissions: true,
  appearance: true,
  storage: true,
  archive: true,
  iphone: true
};

export const isAppSettingsTab = (tab: string): tab is AppSettingsTabId =>
  Object.hasOwn(LINKABLE_SETTINGS_TABS, tab);

export function appDestinationHref(destination: AppDestinationRef): string {
  switch (destination.kind) {
    case "home":
      return `${SCHEME}home`;
    case "space":
      return `${SCHEME}space/${encodePart(destination.space_id)}`;
    case "automation":
      return optionalPart("automation", destination.automation_ref);
    case "task":
      return `${SCHEME}task/${encodePart(destination.item_id)}`;
    case "task_file":
      return `${SCHEME}task/${encodePart(destination.item_id)}/file/${destination.attachment_id}`;
    case "session":
      return destination.turn_id === undefined
        ? `${SCHEME}session/${encodePart(destination.session_ref)}`
        : `${SCHEME}session/${encodePart(destination.session_ref)}/${encodePart(destination.turn_id)}`;
    case "memory":
      return optionalPart("memory", destination.path);
    case "settings":
      return optionalPart("settings", destination.tab);
  }
}

const optionalPart = (kind: string, part: string | undefined): string =>
  part === undefined ? `${SCHEME}${kind}` : `${SCHEME}${kind}/${encodePart(part)}`;

const encodePart = (part: string): string =>
  encodeURIComponent(part).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);

export const isAppDestinationHref = (href: string | undefined): boolean =>
  href !== undefined && href.startsWith(SCHEME);

export const appDestinationBody = (href: string): string =>
  href.startsWith(SCHEME) ? href.slice(SCHEME.length) : href;

export function parseAppDestinationHref(href: string | undefined): AppDestinationRef | null {
  if (!href || !href.startsWith(SCHEME)) return null;
  const body = href.slice(SCHEME.length);
  if (body === "home") return { kind: "home" };
  if (body === "automation") return { kind: "automation", automation_ref: undefined };
  if (body === "work") return { kind: "home" };
  if (body === "memory") return { kind: "memory", path: undefined };
  if (body === "settings") return { kind: "settings", tab: undefined };

  const separator = body.indexOf("/");
  if (separator <= 0) return null;
  const kind = body.slice(0, separator);
  let rest: string;
  try {
    if (kind === "session") {
      const [ref, turn, ...extra] = body.slice(separator + 1).split("/");
      if (!ref || turn === "" || extra.length > 0) return null;
      const session_ref = decodeURIComponent(ref);
      return turn === undefined
        ? { kind: "session", session_ref }
        : { kind: "session", session_ref, turn_id: decodeURIComponent(turn) };
    }
    if (kind === "task" && body.indexOf("/", separator + 1) >= 0) {
      const [ref, word, id, ...extra] = body.slice(separator + 1).split("/");
      if (!ref || word !== "file" || !id || !/^[1-9]\d{0,15}$/.test(id) || extra.length > 0)
        return null;
      return { kind: "task_file", item_id: decodeURIComponent(ref), attachment_id: Number(id) };
    }
    rest = decodeURIComponent(body.slice(separator + 1));
  } catch {
    return null;
  }
  if (rest.length === 0) return null;

  switch (kind) {
    case "space":
      return { kind: "space", space_id: rest };
    case "automation":
      return { kind: "automation", automation_ref: rest };
    case "work":
    case "task":
      return { kind: "task", item_id: rest };
    case "memory":
      return { kind: "memory", path: rest };
    case "settings":
      return isAppSettingsTab(rest) ? { kind: "settings", tab: rest } : null;
    default:
      return null;
  }
}

export const INLINE_ROWS_FENCE = "arden:rows";

export const INLINE_SUMMARY_FENCE = "arden:summary";
export const INLINE_CHART_FENCE = "arden:chart";

export const INLINE_ROWS_MAX_LINES = 50;
const INLINE_ROWS_MAX_BYTES = 4_000;

export type InlineRowRef =
  | { readonly kind: "ref"; readonly href: string; readonly destination: AppDestinationRef }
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

/** react-markdown drops any href whose protocol it does not know, before the
 *  rehype schema ever sees it. */
export function markdownUrlTransform(url: string): string {
  if (PLACEHOLDER.test(url)) return "";
  return url.startsWith(SCHEME) || /^file:/i.test(url) ? url : defaultUrlTransform(url);
}
