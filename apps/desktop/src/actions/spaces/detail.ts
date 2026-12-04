import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { SPACE_CONVERSATION, type UpdateSpaceInput } from "@arden-hq/protocol/spaces";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { navigationYields, type NavigationMode } from "@/actions/navigationMode";
import {
  createSpaceConversation,
  createSpaceMemoryPage as createSpaceMemoryPageApi,
  conversationSessionIdOf,
  generateSpaceInstructions as generateSpaceInstructionsApi,
  updateSpaceSettings as updateSpaceSettingsApi
} from "@/api/spaces";
import type { SpaceDetail } from "@/api/spaces";
import { getState } from "@/stores";
import { refreshSessions } from "@/actions/session-roster";
import { switchSession } from "@/actions/sessions";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import {
  fetchSpaceDetail,
  fetchSpacesOverview,
  refreshSpaceRecords
} from "@/actions/spaces/records";
import { selectMainSpaceId } from "@/stores/session-space";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

export async function createSpaceMemoryPage(key: string): Promise<void> {
  const space = await createSpaceMemoryPageApi(key);
  getState().upsertSpaceRecord(space);
  await Promise.all([fetchSpaceDetail(key), fetchSpacesOverview()]);
}

export async function updateSpaceSettings(key: string, input: UpdateSpaceInput): Promise<void> {
  const s = getState();
  const record = await updateSpaceSettingsApi(key, input);
  s.upsertSpaceRecord(record);
  await Promise.all([fetchSpaceDetail(key), fetchSpacesOverview()]);
}

export async function generateSpaceInstructions(key: string): Promise<void> {
  const s = getState();
  s.upsertSpaceRecord(await generateSpaceInstructionsApi(key));
  await fetchSpaceDetail(key);
}

async function spaceConversationId(detail: SpaceDetail): Promise<string> {
  const opened = conversationSessionIdOf(detail);
  if (opened !== null) return opened;
  const { session_id } = await createSpaceConversation(detail.key);
  const current = getState().spaces.detailByKey[detail.key] ?? detail;
  getState().spaceDetailLoaded({
    ...current,
    conversation: { kind: SPACE_CONVERSATION.opened, session_id }
  });
  await refreshSessions();
  return session_id;
}

export type SpaceOpening = "opened" | "yielded" | "failed";

export async function openSpace(
  key: string,
  mode: NavigationMode = "person"
): Promise<SpaceOpening> {
  const intent = beginNavigation();
  const previousSpace = getState().spaces.openSpaceKey;
  const yielded = (): SpaceOpening => {
    if (!intent.aborted && getState().spaces.openSpaceKey === key)
      getState().openSpace(previousSpace);
    return "yielded";
  };
  if (navigationYields(intent, mode)) return "yielded";
  if (!getState().spaces.detailByKey[key]) {
    const listed = getState().sessions.find(
      (row) => spaceIdOf(row.space) === key && isSpaceConversation(row)
    );
    if (listed) {
      void fetchSpaceDetail(key);
      await switchSession(listed.session_id);
      if (
        getState().currentSessionId === listed.session_id &&
        getState().spaces.openSpaceKey !== key
      )
        getState().openSpace(key);
      return "opened";
    }
    getState().openSpace(key);
    if (!(await fetchSpaceDetail(key))) {
      if (!intent.aborted) getState().openSpace(previousSpace);
      throw new Error("Could not load that Space");
    }
    if (navigationYields(intent, mode)) return yielded();
  }
  const detail = getState().spaces.detailByKey[key];
  if (detail === undefined) throw new Error("Could not load that Space");
  const openedConversationId = conversationSessionIdOf(detail);
  let conversationId: string;
  if (openedConversationId !== null) {
    conversationId = openedConversationId;
  } else {
    if (previousSpace !== key) getState().openSpace(key);
    try {
      conversationId = await spaceConversationId(detail);
    } catch (error) {
      if (navigationYields(intent, mode)) return yielded();
      getState().openSpace(previousSpace);
      showToast({
        id: `space-open-fail:${key}`,
        title: `Couldn’t open ${detail.title}`,
        status: "failed",
        detail: reportActionFailure("open Space", error, { context: { spaceKey: key } }),
        target: { kind: "destination", destination: { kind: "space", space_id: key } }
      });
      return "failed";
    }
    if (navigationYields(intent, mode)) return yielded();
  }
  await switchSession(conversationId);
  if (getState().currentSessionId === conversationId && getState().spaces.openSpaceKey !== key)
    getState().openSpace(key);
  return "opened";
}

export async function openMainSpace(mode: NavigationMode = "person"): Promise<SpaceOpening> {
  const intent = beginNavigation();
  if (selectMainSpaceId(getState()) === null) await refreshSpaceRecords(true);
  if (navigationYields(intent, mode)) return "yielded";
  const mainId = selectMainSpaceId(getState());
  if (mainId === null) throw new Error("Could not load Main");
  return openSpace(mainId, mode);
}

export async function mainConversationId(): Promise<string> {
  if (selectMainSpaceId(getState()) === null) await refreshSpaceRecords(true);
  const mainId = selectMainSpaceId(getState());
  if (mainId === null || !(await fetchSpaceDetail(mainId))) throw new Error("Could not load Main");
  const detail = getState().spaces.detailByKey[mainId];
  if (detail === undefined) throw new Error("Could not load Main");
  return spaceConversationId(detail);
}
