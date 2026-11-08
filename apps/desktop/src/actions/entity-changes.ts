import type { EntityChangedEvent, EntityKind } from "@arden-hq/protocol";
import { fetchAutomations } from "@/actions/automations";
import { fetchSpaceDetail, fetchSpacesOverview, refreshSpaces } from "@/actions/spaces/records";
import { fetchInbox } from "@/actions/inbox-view";
import { invalidateSessionCollectionsRefreshes, refreshSessions } from "@/actions/sessions";
import { announcePermissionsChanged } from "@/api/permissions";
import { coalesce } from "@/lib/data/coalesce";
import { invalidateHomeLetter } from "@/lib/data/homeChanges";
import { resyncMountedWorkCollections } from "@/lib/data/workResync";
import { useStore } from "@/stores";
import { resyncProposals } from "@/stores/proposals";
import { sessionPages } from "@/stores/session-pages";
import { resyncTaskScopes } from "@/stores/tasks";

function rereadOpenSpace(spaceId: string | null): void {
  const open = useStore.getState().spaces.openSpaceKey;
  if (open && (spaceId === null || spaceId === open))
    coalesce(`space-detail:${open}`, () => fetchSpaceDetail(open));
}

const rereads: Record<EntityKind, (id: string | null) => void> = {
  session: () => {
    invalidateSessionCollectionsRefreshes();
    coalesce("entity:sessions", () =>
      Promise.all([refreshSessions(), sessionPages.refreshObserved()])
    );
  },
  space: (id) => {
    coalesce("entity:spaces", () => Promise.all([refreshSpaces(), fetchSpacesOverview()]));
    rereadOpenSpace(id);
  },
  automation: () => coalesce("entity:automations", fetchAutomations),
  permission: () => announcePermissionsChanged(),
  task: () => {
    invalidateHomeLetter("refresh");
    coalesce("entity:tasks", () =>
      Promise.all([resyncTaskScopes(), resyncMountedWorkCollections()])
    );
    coalesce("entity:spaces-overview", fetchSpacesOverview);
    coalesce("entity:inbox", fetchInbox);
    rereadOpenSpace(null);
  },
  proposal: () => coalesce("entity:proposals", resyncProposals)
};

export function applyEntityChanged(event: EntityChangedEvent): void {
  rereads[event.kind](event.id);
}
