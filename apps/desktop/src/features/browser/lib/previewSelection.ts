import type { SessionListItem } from "@/api/types";
import { sessionById } from "@/stores/session-sets";
import { SESSION_OWNER_KIND, SESSION_PRESENTATION_KIND } from "@/lib/protocolValues/sessions";

export interface BrowserPreviewGroup {
  readonly id: string;
  readonly name: string | undefined;
  readonly tabs: readonly BrowserTab[];
  readonly lifecycle: BrowserPreviewGroupLifecycle;
}

export const BROWSER_PREVIEW_GROUP_LIFECYCLE = {
  active: "active",
  settled: "settled",
  unknown: "unknown"
} as const;
type BrowserPreviewGroupLifecycle =
  (typeof BROWSER_PREVIEW_GROUP_LIFECYCLE)[keyof typeof BROWSER_PREVIEW_GROUP_LIFECYCLE];

const BROWSER_PREVIEW_OWNER_MODE = { following: "following", chosen: "chosen" } as const;
type BrowserPreviewOwnerMode =
  (typeof BROWSER_PREVIEW_OWNER_MODE)[keyof typeof BROWSER_PREVIEW_OWNER_MODE];

export interface BrowserPreviewSelection {
  readonly owner: { readonly id: string; readonly mode: BrowserPreviewOwnerMode } | undefined;
  readonly pages: ReadonlyArray<{
    readonly ownerId: string;
    readonly order: readonly string[];
    readonly selectedTabRef: string | undefined;
  }>;
}

export const EMPTY_PREVIEW_SELECTION: BrowserPreviewSelection = { owner: undefined, pages: [] };

export function browserPreviewGroups({
  tabs,
  sessions,
  workingSessionIds,
  agentSessionIds
}: {
  tabs: readonly BrowserTab[];
  sessions: readonly SessionListItem[];
  workingSessionIds: ReadonlySet<string>;
  agentSessionIds: ReadonlySet<string>;
}): BrowserPreviewGroup[] {
  const owners = new Map<string, BrowserTab[]>();
  for (const tab of tabs) {
    const id = tab.session_ref === null ? `tab:${tab.tab_ref}` : `session:${tab.session_ref}`;
    const pages = owners.get(id) ?? [];
    pages.push(tab);
    owners.set(id, pages);
  }
  return [...owners].map(([id, pages]) => {
    const sessionId = pages[0]?.session_ref ?? undefined;
    const session = sessionById(sessions, sessionId);
    const owner =
      session?.presentation?.kind === SESSION_PRESENTATION_KIND.execution
        ? session.presentation.owner
        : null;
    const name =
      owner?.kind === SESSION_OWNER_KIND.task || owner?.kind === SESSION_OWNER_KIND.automation
        ? owner.name
        : undefined;
    const active =
      pages.some((tab) => tab.agent_active) ||
      (sessionId !== undefined && workingSessionIds.has(sessionId));
    return {
      id,
      name,
      tabs: pages,
      lifecycle: lifecycle(
        active,
        session !== undefined || (sessionId !== undefined && agentSessionIds.has(sessionId))
      )
    };
  });
}

export function reconcilePreviewSelection({
  selection,
  groups
}: {
  selection: BrowserPreviewSelection;
  groups: readonly BrowserPreviewGroup[];
}): BrowserPreviewSelection {
  const surviving = selection.pages.filter((page) =>
    groups.some((group) => group.id === page.ownerId)
  );
  const added = groups.filter((group) => !surviving.some((page) => page.ownerId === group.id));
  const pages = [
    ...surviving,
    ...added.map((group) => ({ ownerId: group.id, order: [], selectedTabRef: undefined }))
  ].map((page) => {
    const group = groups.find((item) => item.id === page.ownerId);
    const refs = group?.tabs.map((tab) => tab.tab_ref) ?? [];
    const order = [
      ...page.order.filter((ref) => refs.includes(ref)),
      ...refs.filter((ref) => !page.order.includes(ref))
    ];
    return {
      ...page,
      order,
      selectedTabRef:
        page.selectedTabRef !== undefined && refs.includes(page.selectedTabRef)
          ? page.selectedTabRef
          : latestTab(group?.tabs.filter((tab) => tab.agent_activity_sequence > 0) ?? [])?.tab_ref
    };
  });
  const current = groups.find((group) => group.id === selection.owner?.id);
  const otherActive = groups.filter(
    (group) =>
      group.id !== current?.id && group.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active
  );
  const keep =
    current !== undefined &&
    (selection.owner?.mode === BROWSER_PREVIEW_OWNER_MODE.chosen ||
      current.lifecycle !== BROWSER_PREVIEW_GROUP_LIFECYCLE.settled ||
      otherActive.length === 0);
  const next = keep ? current : latestGroup(otherActive.length > 0 ? otherActive : groups);
  let owner = selection.owner;
  if (!keep)
    owner =
      next === undefined ? undefined : { id: next.id, mode: BROWSER_PREVIEW_OWNER_MODE.following };
  if (
    owner?.id === selection.owner?.id &&
    owner?.mode === selection.owner?.mode &&
    JSON.stringify(pages) === JSON.stringify(selection.pages)
  )
    return selection;
  return { owner, pages };
}

export function previewTarget({
  selection,
  groups
}: {
  selection: BrowserPreviewSelection;
  groups: readonly BrowserPreviewGroup[];
}): BrowserTab | undefined {
  const group = groups.find((item) => item.id === selection.owner?.id);
  if (group === undefined) return undefined;
  const selectedTabRef = selection.pages.find((page) => page.ownerId === group.id)?.selectedTabRef;
  return group.tabs.find((tab) => tab.tab_ref === selectedTabRef);
}

function latestGroup(groups: readonly BrowserPreviewGroup[]): BrowserPreviewGroup | undefined {
  return groups.reduce<BrowserPreviewGroup | undefined>((latest, group) => {
    const tab = latestTab(group.tabs);
    if (tab === undefined || tab.agent_activity_sequence === 0) return latest;
    if (latest === undefined) return group;
    const previous = latestTab(latest.tabs);
    if (group.lifecycle !== latest.lifecycle)
      return group.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active ? group : latest;
    return tab.agent_activity_at > (previous?.agent_activity_at ?? 0) ? group : latest;
  }, undefined);
}

function latestTab(tabs: readonly BrowserTab[]): BrowserTab | undefined {
  return tabs.reduce<BrowserTab | undefined>((latest, tab) => {
    if (latest === undefined) return tab;
    if (tab.agent_active !== latest.agent_active) return tab.agent_active ? tab : latest;
    return tab.agent_activity_at > latest.agent_activity_at ? tab : latest;
  }, undefined);
}

function lifecycle(active: boolean, known: boolean): BrowserPreviewGroup["lifecycle"] {
  if (active) return "active";
  return known ? "settled" : "unknown";
}
