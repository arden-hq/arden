import { sleep } from "@arden-hq/std/sleep";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import {
  createSpaceConversation,
  createSpaceMemoryPage as createSpaceMemoryPageApi,
  generateSpaceInstructions as generateSpaceInstructionsApi,
  type SpaceSettingsPatch,
  updateSpaceSettings as updateSpaceSettingsApi
} from "@/api/spaces";
import type { SpaceDetail } from "@/api/spaces";
import { getState } from "@/stores";
import { refreshSessions, switchSession } from "@/actions/sessions";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { fetchSpaceDetail, fetchSpacesOverview } from "@/actions/spaces/records";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

export async function createSpaceMemoryPage(key: string): Promise<void> {
  const space = await createSpaceMemoryPageApi(key);
  getState().upsertSpaceRecord(space);
  await Promise.all([fetchSpaceDetail(key), fetchSpacesOverview()]);
}

export async function updateSpaceSettings(key: string, patch: SpaceSettingsPatch): Promise<void> {
  const s = getState();
  const record = await updateSpaceSettingsApi(key, patch);
  s.upsertSpaceRecord(record);
  await Promise.all([fetchSpaceDetail(key), fetchSpacesOverview()]);
}

export async function generateSpaceInstructions(key: string): Promise<void> {
  const s = getState();
  s.upsertSpaceRecord(await generateSpaceInstructionsApi(key));
  await fetchSpaceDetail(key);
}

async function spaceConversationId(detail: SpaceDetail): Promise<string> {
  if (detail.conversation_session_id) return detail.conversation_session_id;
  const { session_id } = await createSpaceConversation(detail.key);
  const current = getState().spaces.detailByKey[detail.key] ?? detail;
  getState().spaceDetailLoaded({ ...current, conversation_session_id: session_id });
  await refreshSessions();
  return session_id;
}

export async function openSpace(key: string): Promise<void> {
  const intent = beginNavigation();
  const previousSpace = getState().spaces.openSpaceKey;
  if (!getState().spaces.detailByKey[key]) {
    getState().openSpace(key);
    const listed = getState().sessions.find(
      (row) => row.space_id === key && isSpaceConversation(row)
    );
    if (listed) {
      void fetchSpaceDetail(key);
      await switchSession(listed.session_id);
      return;
    }
    if (!(await fetchSpaceDetail(key))) {
      if (!intent.aborted) getState().openSpace(previousSpace);
      throw new Error("Could not load that Space");
    }
    if (intent.aborted) return;
  }
  if (previousSpace !== key) {
    getState().openSpace(key);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await sleep(0);
    if (intent.aborted) return;
  }
  const detail = getState().spaces.detailByKey[key];
  if (detail === undefined) throw new Error("Could not load that Space");
  let conversationId: string;
  try {
    conversationId = await spaceConversationId(detail);
  } catch (error) {
    if (intent.aborted) return;
    getState().openSpace(previousSpace);
    showToast({
      id: `space-open-fail:${key}`,
      title: `Couldn’t open ${detail.title}`,
      status: "failed",
      detail: reportActionFailure("open Space", error, { context: { spaceKey: key } }),
      target: { kind: "destination", destination: { kind: "space", space_id: key } }
    });
    return;
  }
  if (intent.aborted) return;
  await switchSession(conversationId);
  if (getState().currentSessionId === conversationId && getState().spaces.openSpaceKey !== key)
    getState().openSpace(key);
}
