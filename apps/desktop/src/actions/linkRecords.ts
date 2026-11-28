import { fetchSpaceByRef, fetchTaskByRef, fetchWorkPage, type SpaceTask } from "@/api/spaces";
import type { Space } from "@/api/types";
import { getState } from "@/stores";
import type { State } from "@/stores/types";
import { useTaskStore } from "@/stores/tasks";
import {
  APP_DESTINATION_REF_KIND,
  type AppDestinationRef,
  type SpaceTarget,
  type TaskTarget
} from "@/lib/navigation/appDestination";

export function spaceRecordIn(state: State, target: SpaceTarget): Space | undefined {
  const { recordsById } = state.spaces;
  if ("space_id" in target) return recordsById[target.space_id];
  return Object.values(recordsById).find((record) => record.space_ref === target.space_ref);
}

export const loadedSpaceOf = (target: SpaceTarget): Space | undefined =>
  spaceRecordIn(getState(), target);

export function loadedTaskOf(target: TaskTarget): SpaceTask | undefined {
  const { tasks, peekSeed } = useTaskStore.getState();
  if ("item_id" in target) return tasks.get(target.item_id);
  for (const task of tasks.values()) if (task.task_ref === target.task_ref) return task;
  return peekSeed?.task_ref === target.task_ref ? peekSeed : undefined;
}

export async function spaceOf(target: SpaceTarget): Promise<Space | undefined> {
  const loaded = loadedSpaceOf(target);
  if (loaded !== undefined || "space_id" in target) return loaded;
  const fetched = await fetchSpaceByRef(target.space_ref);
  if (fetched !== undefined) getState().upsertSpaceRecord(fetched);
  return fetched;
}

export async function taskOf(target: TaskTarget): Promise<SpaceTask | undefined> {
  const loaded = loadedTaskOf(target);
  if (loaded !== undefined) return loaded;
  if ("task_ref" in target) return fetchTaskByRef(target.task_ref);
  const { item_id } = target;
  return (await fetchWorkPage({ limit: 1, targetItemId: item_id })).page.items.find(
    (item) => item.item_id === item_id
  );
}

export async function taskItemIdOf(target: TaskTarget): Promise<string | undefined> {
  return "item_id" in target ? target.item_id : (await taskOf(target))?.item_id;
}

export async function spaceIdForTarget(target: SpaceTarget): Promise<string | undefined> {
  return "space_id" in target ? target.space_id : (await spaceOf(target))?.space_id;
}

export function loadedRefOf(state: State, destination: AppDestinationRef): string | undefined {
  if (destination.kind === APP_DESTINATION_REF_KIND.space && "space_id" in destination)
    return spaceRecordIn(state, destination)?.space_ref;
  if (
    (destination.kind === APP_DESTINATION_REF_KIND.task ||
      destination.kind === APP_DESTINATION_REF_KIND.taskFile) &&
    "item_id" in destination
  )
    return loadedTaskOf(destination)?.task_ref;
  return undefined;
}

export function withRef(
  destination: AppDestinationRef,
  ref: string | undefined
): AppDestinationRef {
  if (ref === undefined) return destination;
  if (destination.kind === APP_DESTINATION_REF_KIND.space)
    return { kind: destination.kind, space_ref: ref };
  if (
    destination.kind === APP_DESTINATION_REF_KIND.task ||
    destination.kind === APP_DESTINATION_REF_KIND.taskFile
  ) {
    if (!("item_id" in destination)) return destination;
    const { item_id: _itemId, ...rest } = destination;
    return { ...rest, task_ref: ref };
  }
  return destination;
}
