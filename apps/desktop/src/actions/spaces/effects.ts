import { SPACE_CHANGE, SPACE_EXPECTED } from "@arden-hq/protocol/spaces";
import { pagePathOf } from "@/domain/space/spaceActions";
import type { MenuEntry } from "@/lib/menu/model";
import { createSpaceMemoryPage, updateSpaceSettings } from "@/actions/spaces/detail";
import { fetchSpacesOverview, refreshSpaces } from "@/actions/spaces/records";
import { eachArchived, fetchArchivedSessions } from "@/actions/session-archive";
import { switchSession } from "@/actions/sessions";
import { archiveSpaceApi, busySpaceChatsOf } from "@/api/sessions";
import { stopRunningQuestion } from "@/domain/chat/runningWork";
import { permanentlyDeleteSpaceApi, restoreSpace } from "@/api/spaces";
import { isApiStatus } from "@/api/core";
import { showNotice } from "@/lib/toast/toast";
import { navigateHome, navigateToSpace, navigateToMemory } from "@/actions/navigation";
import { getState } from "@/stores";
import { archivedSpacesRemote, automationsRemote } from "@/stores/server-lists";
import { appDestinationHref } from "@/lib/navigation/appDestination";
import { copyText } from "@/lib/desktop/clipboard";
import {
  isDangerAction,
  spaceActionBands,
  spaceActionsOffered,
  type SpaceActionContext,
  type SpaceActionTarget,
  type SpaceEffectAction,
  type SpaceOfferedAction
} from "@/domain/space/spaceActions";
import { archiveSpaceQuestion } from "@/domain/automation/automationFilters";
import { askForText, confirmWithOwner } from "@/lib/desktop/ask";
import { reportActionFailure } from "@/lib/format/actionFailure";

function spaceNow(space: SpaceActionTarget): SpaceActionTarget {
  const row = getState().spaces.overview?.spaces.find((live) => live.key === space.key);
  if (!row) return space;
  return { ...space, title: row.title, page_path: pagePathOf(row.page) };
}

export async function performSpaceAction(
  action: SpaceEffectAction,
  target: SpaceActionTarget
): Promise<void> {
  const space = spaceNow(target);
  switch (action.id) {
    case "open-space":
      await navigateToSpace(space.key);
      return;
    case "open-memory": {
      if (!space.page_path) await createSpaceMemoryPage(space.key);
      const recorded = getState().spaces.recordsById[space.key];
      const path = space.page_path ?? (recorded === undefined ? null : pagePathOf(recorded.page));
      if (!path) throw new Error("Memory page was not returned");
      await navigateToMemory(path);
      return;
    }
    case "copy-link":
      await copyText(appDestinationHref({ kind: "space", space_ref: space.space_ref }));
      return;
    case "archive": {
      const state = getState();
      const question = archiveSpaceQuestion(
        automationsRemote.get() ?? [],
        state.sessions,
        space.key
      );
      if (question !== null && !(await confirmWithOwner(question))) return;
      const wasOpen = state.spaces.openSpaceKey === space.key;
      if (!(await archiveSpace(space.key))) return;
      if (wasOpen) await navigateHome();
      return;
    }
  }
}

export async function askToRenameSpace(target: SpaceActionTarget): Promise<void> {
  const space = spaceNow(target);
  const next = await askForText({
    title: "Rename Space",
    label: "Space name",
    initial: space.title,
    confirmLabel: "Rename"
  });
  if (next !== null)
    await updateSpaceSettings(space.key, {
      expected: { kind: SPACE_EXPECTED.latest },
      changes: [{ kind: SPACE_CHANGE.name, name: next }]
    });
}

export function spaceMenuEntries(
  context: SpaceActionContext,
  openPanel?: (panel: SpaceMenuPanel) => void
): MenuEntry[] {
  const { space } = context;
  const entries: MenuEntry[] = [];
  for (const band of spaceActionBands(spaceActionsOffered(context))) {
    const rows = band.actions.flatMap((action) => {
      const entry = spaceMenuEntry(action, space, openPanel);
      return entry ? [entry] : [];
    });
    if (rows.length === 0) continue;
    if (entries.length > 0) entries.push({ id: `separator:${band.band}`, type: "separator" });
    entries.push(...rows);
  }
  return entries;
}

export function runSpaceAction(label: string, work: () => Promise<void>): void {
  const verb = label.replace(/…$/, "");
  work().catch((error: unknown) => {
    showNotice(
      {
        title: `Couldn’t ${verb.charAt(0).toLowerCase()}${verb.slice(1)}`,
        detail: reportActionFailure(`Space menu: ${label}`, error),
        status: { word: "failed", tone: "danger" }
      },
      `space-action-fail:${label}`
    );
  });
}

type SpaceMenuPanel = Extract<SpaceOfferedAction, { kind: "panel" }>["panel"];

function spaceMenuEntry(
  action: SpaceOfferedAction,
  space: SpaceActionTarget,
  openPanel: ((panel: SpaceMenuPanel) => void) | undefined
): MenuEntry | null {
  const shared = {
    id: action.id,
    label: action.label,
    tone: isDangerAction(action) ? ("danger" as const) : undefined,
    disabled: action.availability.state === "disabled"
  };
  switch (action.kind) {
    case "destination":
      return {
        ...shared,
        run: () => runSpaceAction(shared.label, () => performSpaceAction(action, space))
      };
    case "async":
      return {
        ...shared,
        shortcut: action.trailing?.keys.join(""),
        run: () => runSpaceAction(shared.label, () => performSpaceAction(action, space))
      };
    case "inline-edit":
      return {
        ...shared,
        run: () => runSpaceAction(shared.label, () => askToRenameSpace(space))
      };
    case "panel":
      return openPanel === undefined ? null : { ...shared, run: () => openPanel(action.panel) };
  }
}

async function archiveSpace(spaceId: string): Promise<boolean> {
  const before = getState();
  const title = before.spaces.recordsById[spaceId]?.name ?? "Space";
  const returnTo = before.spaces.openSpaceKey === spaceId ? before.currentSessionId : null;
  try {
    await archiveSpaceApi(spaceId, { stop: false });
  } catch (error) {
    const busy = busySpaceChatsOf(error);
    if (busy === undefined) throw error;
    if (!(await confirmWithOwner(stopRunningQuestion(busy, "archive", title)))) return false;
    await archiveSpaceApi(spaceId, { stop: true });
  }
  const latest = getState();
  latest.archiveSpaceRecord(spaceId);
  archivedSpacesRemote.clear();
  if (latest.pendingNewChatSpaceId === spaceId) latest.beginNewChatDraft(null);
  showNotice({
    title: `${title} archived`,
    action: { label: "Undo", onClick: () => void undoSpaceArchive(spaceId, title, returnTo) }
  });
  await reloadSpaceLists();
  return true;
}

const SPACE_RESTORE_REFUSED = "Its name or its Memory page is in the way.";

async function takeSpaceBack(spaceId: string): Promise<void> {
  try {
    getState().upsertSpaceRecord(await restoreSpace(spaceId));
  } catch (cause) {
    throw isApiStatus(cause, 409) ? new Error(SPACE_RESTORE_REFUSED) : cause;
  }
  archivedSpacesRemote.set(
    (archivedSpacesRemote.get() ?? []).filter((space) => space.space_id !== spaceId)
  );
}

function reloadSpaceLists(): Promise<unknown> {
  return Promise.all([refreshSpaces(), fetchSpacesOverview()]);
}

async function undoSpaceArchive(
  spaceId: string,
  title: string,
  returnTo: string | null
): Promise<void> {
  try {
    await takeSpaceBack(spaceId);
  } catch (cause) {
    showNotice({
      title: `Couldn’t bring ${title} back`,
      detail: reportActionFailure("restore archived Space", cause, { context: { spaceId } }),
      status: { word: "failed", tone: "danger" }
    });
    return;
  }
  try {
    await reloadSpaceLists();
    if (returnTo) await switchSession(returnTo);
  } catch (error) {
    console.warn("[arden] reload after restoring a Space failed", { spaceId, error });
    showNotice({
      title: `${title} is back`,
      detail: "The lists didn’t reload, or the Chat you were in didn’t open."
    });
  }
}

export async function restoreArchivedSpace(spaceId: string): Promise<void> {
  await takeSpaceBack(spaceId);
  await reloadSpaceLists();
}

export async function restoreArchivedSpaces(spaceIds: ReadonlyArray<string>): Promise<void> {
  try {
    await eachArchived(spaceIds, takeSpaceBack);
  } finally {
    await reloadSpaceLists();
  }
}

async function removeArchivedSpace(spaceId: string): Promise<void> {
  await permanentlyDeleteSpaceApi(spaceId);
  archivedSpacesRemote.set(
    (archivedSpacesRemote.get() ?? []).filter((space) => space.space_id !== spaceId)
  );
}

export async function permanentlyDeleteArchivedSpace(spaceId: string): Promise<void> {
  await removeArchivedSpace(spaceId);
  await fetchArchivedSessions();
}

export async function permanentlyDeleteArchivedSpaces(
  spaceIds: ReadonlyArray<string>
): Promise<void> {
  try {
    await eachArchived(spaceIds, removeArchivedSpace);
  } finally {
    await fetchArchivedSessions();
  }
}
