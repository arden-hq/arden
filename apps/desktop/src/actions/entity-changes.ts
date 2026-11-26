import { ENTITY_TARGET } from "@/lib/protocolValues/misc";
import type { EntityChangedEvent, EntityKind } from "@arden-hq/protocol";
import { fetchAutomations } from "@/actions/automations";
import { fetchSpaceDetail, fetchSpacesOverview, refreshSpaces } from "@/actions/spaces/records";
import { fetchInbox } from "@/actions/inbox-view";
import { invalidateSessionCollectionsRefreshes, refreshSessions } from "@/actions/session-roster";
import { announcePermissionsChanged } from "@/api/permissions";
import { coalesce } from "@/lib/data/coalesce";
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
    coalesce("entity:tasks", resyncTaskScopes);
    coalesce("entity:spaces-overview", fetchSpacesOverview);
    coalesce("entity:inbox", fetchInbox);
    rereadOpenSpace(null);
  },
  proposal: () => coalesce("entity:proposals", resyncProposals)
};

export function applyEntityChanged(event: EntityChangedEvent): void {
  rereads[event.kind](event.target.kind === ENTITY_TARGET.one ? event.target.id : null);
}
