import {
  spaceDecoders,
  spaceRequests,
  spaceRoutes,
  SPACE_CONVERSATION,
  type SpaceConversationResponse,
  type SpaceDetail,
  type SpaceSummary,
  type SpacesOverview,
  type UpdateSpaceInput
} from "@arden-hq/protocol/spaces";

import {
  PAGE_NEXT,
  WORK_PAGE_SCOPE,
  WORK_PAGE_START,
  workDecoders,
  workRequests,
  workRoutes,
  type CreateSpaceTaskAttachmentInput,
  type SpaceWorkPage,
  type SpaceWorkPageOptions,
  type WorkPageScope,
  type WorkPageStart,
  type SpaceTask,
  type SpaceTaskAttachment,
  type SpaceTaskComment,
  type SpaceTaskStatus,
  type SpaceTaskWaitingOn,
  type StopSpaceTaskResponse,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { apiDecoded, isApiStatus } from "@/api/core";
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
  TaskChange
};

export function conversationSessionIdOf(detail: SpaceDetail | undefined): string | null {
  return detail?.conversation.kind === SPACE_CONVERSATION.opened
    ? detail.conversation.session_id
    : null;
}

export function fetchSpacesOverview(): Promise<SpacesOverview> {
  return apiDecoded(spaceRoutes.overview, spaceDecoders.overview);
}

export function savePinnedSpaces(spaceIds: readonly string[]): Promise<SpacesOverview> {
  return apiDecoded(spaceRoutes.pinned, spaceDecoders.overview, {
    method: "PUT",
    body: spaceRequests.pinned({ space_ids: spaceIds })
  });
}

export async function fetchSpaceByRef(spaceRef: string): Promise<Space | undefined> {
  try {
    return await apiDecoded(spaceRoutes.byRef(spaceRef), spaceDecoders.space);
  } catch (error) {
    if (isApiStatus(error, 404)) return undefined;
    throw error;
  }
}

export async function fetchTaskByRef(taskRef: string): Promise<SpaceTask | undefined> {
  try {
    return await apiDecoded(workRoutes.byRef(taskRef), workDecoders.task);
  } catch (error) {
    if (isApiStatus(error, 404)) return undefined;
    throw error;
  }
}

export function fetchSpaceDetail(key: string): Promise<SpaceDetail> {
  return apiDecoded(spaceRoutes.item(key), spaceDecoders.detail);
}

export function createSpaceConversation(key: string): Promise<SpaceConversationResponse> {
  return apiDecoded(spaceRoutes.conversation(key), spaceDecoders.conversation, { method: "POST" });
}

export function updateSpaceTask(
  currentTask: SpaceTask,
  changes: ReadonlyArray<TaskChange>
): Promise<SpaceTask> {
  return apiDecoded(workRoutes.item(currentTask.item_id), workDecoders.task, {
    method: "PATCH",
    body: workRequests.update(currentTask, changes)
  });
}

export function updateSpaceSettings(key: string, input: UpdateSpaceInput): Promise<Space> {
  return apiDecoded(spaceRoutes.item(key), spaceDecoders.space, {
    method: "PATCH",
    body: spaceRequests.update(input)
  });
}

export function restoreSpace(key: string): Promise<Space> {
  return apiDecoded(spaceRoutes.restore(key), spaceDecoders.space, { method: "POST" });
}

export async function permanentlyDeleteSpaceApi(key: string): Promise<void> {
  await apiDecoded(spaceRoutes.permanentDelete(key), spaceDecoders.deleted, { method: "DELETE" });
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

export interface WorkQuery {
  readonly sessionId?: string;
  readonly itemId?: string;
  readonly spaceId?: string;
  readonly targetItemId?: string;
  readonly limit: number;
}

export interface WorkPart {
  readonly page: SpaceWorkPage;
  readonly nextCursor: string | undefined;
}

function workScope(query: WorkQuery): WorkPageScope {
  if (query.itemId) return { kind: WORK_PAGE_SCOPE.item, item_id: query.itemId };
  if (query.sessionId) return { kind: WORK_PAGE_SCOPE.chat, session_id: query.sessionId };
  if (query.spaceId) return { kind: WORK_PAGE_SCOPE.space, space_id: query.spaceId };
  return { kind: WORK_PAGE_SCOPE.all };
}

function workStart(query: WorkQuery, cursor: string | undefined): WorkPageStart {
  if (cursor !== undefined) return { kind: WORK_PAGE_START.after, cursor };
  if (query.targetItemId) return { kind: WORK_PAGE_START.with_item, item_id: query.targetItemId };
  return { kind: WORK_PAGE_START.first };
}

function workPageOptions(query: WorkQuery, cursor: string | undefined): SpaceWorkPageOptions {
  return { scope: workScope(query), start: workStart(query, cursor), limit: query.limit };
}

export async function fetchWorkPage(query: WorkQuery, cursor?: string): Promise<WorkPart> {
  const page = await apiDecoded(workRoutes.page(workPageOptions(query, cursor)), workDecoders.page);
  return { page, nextCursor: page.next.kind === PAGE_NEXT.more ? page.next.cursor : undefined };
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

export function createSpaceTaskComment(itemId: string, body: string): Promise<SpaceTaskComment> {
  return apiDecoded(workRoutes.comment(itemId), workDecoders.comment, {
    method: "POST",
    body: workRequests.comment({ body })
  });
}
