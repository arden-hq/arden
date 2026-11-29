import type { Space } from "@/api/types";
import { SPACE_STATE } from "@arden-hq/protocol/spaces";

export function usableSpaces(spaces: readonly Space[]): readonly Space[] {
  return spaces.filter((space) => space.state.kind === SPACE_STATE.active);
}
