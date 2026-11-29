import { TASK_SPACE, type TaskSpace } from "@arden-hq/protocol";
import type { SpaceTask } from "@/api/spaces";

export function linkedSpaceId(space: TaskSpace | SpaceTask["space"]): string | null {
  return space.kind === TASK_SPACE.space ? space.space_id : null;
}
