import type { SessionListItem } from "@/api/types";
import { sessionById } from "@/stores/session-sets";

export interface BrowserPreviewGroup {
  readonly id: string;
  readonly name: string | undefined;
  readonly tabs: readonly BrowserTab[];
  readonly lifecycle: BrowserPreviewGroupLifecycle;
}

type BrowserPreviewGroupLifecycle = "active" | "settled" | "unknown";

type BrowserPreviewOwnerMode = "following" | "chosen";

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
  agentSessionIds,
  engagedTabRefs
}: {
  tabs: readonly BrowserTab[];
  sessions: readonly SessionListItem[];
  agentSessionIds: ReadonlySet<string>;
  engagedTabRefs?: ReadonlySet<string> | undefined;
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
    const owner = session?.presentation?.kind === "execution" ? session.presentation.owner : null;
    const name = owner?.kind === "task" || owner?.kind === "automation" ? owner.name : undefined;
    const active = pages.some(
      (tab) =>
        tab.ownership === "agent" && (tab.agent_active || engagedTabRefs?.has(tab.tab_ref) === true)
    );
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
  const following = selection.owner?.mode !== "chosen";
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
    const activeTab = group?.tabs.find((tab) => tab.agent_active);
    const keepChosen =
      (!following || activeTab === undefined) &&
      page.selectedTabRef !== undefined &&
      refs.includes(page.selectedTabRef);
    return {
      ...page,
      order,
      selectedTabRef: keepChosen
        ? page.selectedTabRef
        : (
            activeTab ??
            latestTab(group?.tabs.filter((tab) => tab.agent_activity_sequence > 0) ?? [])
          )?.tab_ref
    };
  });
  const current = groups.find((group) => group.id === selection.owner?.id);
  const otherActive = groups.filter(
    (group) => group.id !== current?.id && group.lifecycle === "active"
  );
  const keep =
    current !== undefined &&
    (selection.owner?.mode === "chosen" ||
      current.lifecycle !== "settled" ||
      otherActive.length === 0);
  const next = keep ? current : latestGroup(otherActive.length > 0 ? otherActive : groups);
  let owner = selection.owner;
  if (!keep) owner = next === undefined ? undefined : { id: next.id, mode: "following" };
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
    if (group.lifecycle !== latest.lifecycle) return group.lifecycle === "active" ? group : latest;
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
