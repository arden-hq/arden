import {
  spaceDecoders,
  spaceRequests,
  spaceRoutes,
  type SpaceConversationResponse,
  type SpaceDetail,
  type SpaceSummary,
  type SpacesOverview,
  type UpdateSpaceInput
} from "@arden-hq/protocol/spaces";

import {
  workDecoders,
  workRequests,
  workRoutes,
  type CreateSpaceTaskAttachmentInput,
  type SpaceWorkPage,
  type SpaceWorkPageOptions,
  type SpaceTask,
  type SpaceTaskAttachment,
  type SpaceTaskStatus,
  type SpaceTaskWaitingOn,
  type UpdateSpaceTaskPatch,
  type StopSpaceTaskResponse
} from "@arden-hq/protocol/spaces/work";
import { apiDecoded } from "@/api/core";
import type { Space } from "@/api/types";

export async function createSpaceMemoryPage(key: string): Promise<Space> {
  return apiDecoded(spaceRoutes.page(key), spaceDecoders.space, { method: "POST" });
}

export type {
  SpaceDetail,
  SpaceSummary,
  SpaceTask,
  SpaceTaskAttachment,
  SpaceTaskStatus,
  SpaceTaskWaitingOn,
  SpacesOverview,
  UpdateSpaceTaskPatch
};

export type SpaceSettingsPatch = Pick<
  UpdateSpaceInput,
  "name" | "instructions" | "mark" | "expected_updated_at"
>;

export function fetchSpacesOverview(): Promise<SpacesOverview> {
  return apiDecoded(spaceRoutes.overview, spaceDecoders.overview);
}

export function savePinnedSpaces(spaceIds: readonly string[]): Promise<SpacesOverview> {
  return apiDecoded(spaceRoutes.pinned, spaceDecoders.overview, {
    method: "PUT",
    body: spaceRequests.pinned({ space_ids: spaceIds })
  });
}

export function fetchSpaceDetail(key: string): Promise<SpaceDetail> {
  return apiDecoded(spaceRoutes.item(key), spaceDecoders.detail);
}

export function createSpaceConversation(key: string): Promise<SpaceConversationResponse> {
  return apiDecoded(spaceRoutes.conversation(key), spaceDecoders.conversation, { method: "POST" });
}

export function updateSpaceTask(
  currentTask: SpaceTask,
  patch: UpdateSpaceTaskPatch
): Promise<SpaceTask> {
  return apiDecoded(workRoutes.item(currentTask.item_id), workDecoders.task, {
    method: "PATCH",
    body: workRequests.update(currentTask, patch)
  });
}

export function updateSpaceSettings(key: string, patch: SpaceSettingsPatch): Promise<Space> {
  return apiDecoded(spaceRoutes.item(key), spaceDecoders.space, {
    method: "PATCH",
    body: spaceRequests.update(patch)
  });
}

export function restoreSpace(key: string): Promise<Space> {
  return apiDecoded(spaceRoutes.restore(key), spaceDecoders.space, { method: "POST" });
}

export async function listArchivedSpacesApi(): Promise<Space[]> {
  const response = await apiDecoded(spaceRoutes.archived, spaceDecoders.list);
  return [...response.spaces];
}

export function generateSpaceInstructions(key: string): Promise<Space> {
  return apiDecoded(spaceRoutes.instructions(key), spaceDecoders.space, {
    method: "POST"
  });
}

export function stopSpaceTask(task: SpaceTask): Promise<StopSpaceTaskResponse> {
  return apiDecoded(workRoutes.stop(task.item_id), workDecoders.stop, {
    method: "POST",
    body: workRequests.stop(task)
  });
}

export function fetchWorkPage(options: SpaceWorkPageOptions = {}): Promise<SpaceWorkPage> {
  return apiDecoded(workRoutes.page(options), workDecoders.page);
}

export async function moveTaskToChatApi({
  itemId,
  sessionId
}: {
  itemId: string;
  sessionId: string;
}): Promise<void> {
  await apiDecoded(workRoutes.taskChat(itemId), workDecoders.ok, {
    method: "POST",
    body: workRequests.moveToChat({ session_id: sessionId })
  });
}

export async function markTaskResultRead({
  itemId,
  resultKey
}: {
  itemId: string;
  resultKey: string;
}): Promise<void> {
  await apiDecoded(workRoutes.resultRead(itemId), workDecoders.ok, {
    method: "POST",
    body: workRequests.resultRead({ result_key: resultKey })
  });
}

export function createSpaceTaskAttachment(
  itemId: string,
  input: CreateSpaceTaskAttachmentInput
): Promise<SpaceTaskAttachment> {
  return apiDecoded(workRoutes.attachmentUpload(itemId), workDecoders.attachment, {
    method: "POST",
    body: workRequests.attachment(input)
  });
}
