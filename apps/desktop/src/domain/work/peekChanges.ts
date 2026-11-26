import { LINK_STATE, PLACE_STATE, TITLE_STATE } from "@/lib/protocolValues/states";
import type { ChangeEntry, ChangeEvidence } from "@arden-hq/protocol/chat";
import { parseAppDestinationHref, type AppDestinationRef } from "@/lib/navigation/appDestination";
import { filePlace } from "@/lib/navigation/fileLocation";
import { parseLocalFileHref } from "@/lib/navigation/localFileHref";
import type { ActivityItem } from "@/stores/activity-types";
import { CHANGE_ENTRY_OUTCOME, CHANGE_ENTRY_VERSION_KIND } from "@/lib/protocolValues/chat";

type ChangeDomain = ChangeEntry["domain"];

export const CHANGED_DOMAIN = {
  task: "task",
  proposal: "proposal",
  space: "space",
  automation: "automation",
  file: "file",
  memory: "memory",
  email: "email",
  calendar: "calendar",
  document: "document",
  other: "other"
} as const satisfies Record<string, ChangeDomain>;

export type ChangedDomain = (typeof CHANGED_DOMAIN)[keyof typeof CHANGED_DOMAIN];

const SHOWN_DOMAINS: ReadonlySet<ChangeDomain> = new Set(Object.values(CHANGED_DOMAIN));

export const CHANGE_MADE = { created: "created", edited: "edited" } as const;
type ChangeMade = (typeof CHANGE_MADE)[keyof typeof CHANGE_MADE];

export const CHANGE_OPEN_KIND = { app: "app", web: "web", file: "file" } as const;

export type ChangeOpen =
  | { readonly kind: typeof CHANGE_OPEN_KIND.file; readonly path: string }
  | { readonly kind: typeof CHANGE_OPEN_KIND.app; readonly destination: AppDestinationRef }
  | { readonly kind: typeof CHANGE_OPEN_KIND.web; readonly url: string };

export interface PeekChange {
  readonly ref: string;
  readonly domain: ChangedDomain;
  readonly made: ChangeMade;
  readonly name: string;
  readonly detail: string | null;
  readonly open: ChangeOpen | null;
}

function isShown(domain: ChangeDomain): domain is ChangedDomain {
  return SHOWN_DOMAINS.has(domain);
}

function evidenceOf(item: ActivityItem): readonly ChangeEvidence[] {
  const nested = (item.codeModeTrace?.tools ?? []).flatMap((tool) =>
    tool.changeEvidence === null ? [] : [tool.changeEvidence]
  );
  return item.changeEvidence === null ? nested : [item.changeEvidence, ...nested];
}

function hrefOpen(href: string | undefined): ChangeOpen | null {
  if (href === undefined) return null;
  const destination = parseAppDestinationHref(href);
  if (destination !== null) return { kind: "app", destination };
  return /^https?:\/\//i.test(href) ? { kind: "web", url: href } : null;
}

function described(
  entry: ChangeEntry & { readonly domain: ChangedDomain }
): Omit<PeekChange, "made"> | null {
  const linked = hrefOpen(entry.link.kind === LINK_STATE.linked ? entry.link.href : undefined);
  if (entry.domain === CHANGED_DOMAIN.file) {
    const path = parseLocalFileHref(entry.resource_ref);
    if (path === null) return null;
    const place = filePlace(path);
    return {
      ref: entry.resource_ref,
      domain: entry.domain,
      name: place.name,
      detail: place.where,
      open: linked ?? { kind: "file", path }
    };
  }
  if (entry.title.kind !== TITLE_STATE.titled) return null;
  return {
    ref: entry.resource_ref,
    domain: entry.domain,
    name: entry.title.text,
    detail: entry.place.kind === PLACE_STATE.placed ? entry.place.place : null,
    open: linked
  };
}

export function peekChanges(steps: readonly ActivityItem[]): readonly PeekChange[] {
  const rows = new Map<string, PeekChange>();
  for (const evidence of steps.flatMap(evidenceOf)) {
    for (const entry of evidence.entries) {
      if (entry.outcome !== CHANGE_ENTRY_OUTCOME.applied) continue;
      const { domain } = entry;
      if (!isShown(domain)) continue;
      const row = described({ ...entry, domain });
      if (row === null) continue;
      const first = rows.get(row.ref);
      const made: ChangeMade =
        first?.made ??
        (entry.before.kind === CHANGE_ENTRY_VERSION_KIND.absent
          ? CHANGE_MADE.created
          : CHANGE_MADE.edited);
      rows.set(row.ref, { ...row, made });
    }
  }
  return [...rows.values()];
}
