import type { Space } from "@/api/types";

export function usableSpaces(spaces: readonly Space[]): readonly Space[] {
  return spaces.filter((space) => space.archived_at === null);
}
