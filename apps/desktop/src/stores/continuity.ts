import {
  acknowledgeSpaceContinuity,
  fetchSpaceContinuity,
  type SpaceContinuityStateResponse,
  type RenderedContinuityRecord
} from "@/api/continuity";
import { isApiStatus } from "@/api/core";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { createRemoteCollection, type RemoteEntry } from "@/lib/data/remoteCollection";

export type SpaceContinuityEntry = RemoteEntry<SpaceContinuityStateResponse | null>;

const spaceContinuity = createRemoteCollection<string, SpaceContinuityStateResponse | null>({
  name: "continuity",
  keyOf: (spaceId) => spaceId,
  read: fetchSpaceContinuity,
  initial: null,
  refreshing: "held"
});

const acknowledging = new Map<string, string>();

export function refreshSpaceContinuity(spaceId: string): Promise<void> {
  return spaceContinuity.refresh(spaceId);
}

export function useSpaceContinuity(spaceId: string | null): SpaceContinuityEntry | null {
  return spaceContinuity.useEntry(spaceId);
}

export async function acknowledgeContinuity(
  spaceId: string,
  rendered: readonly RenderedContinuityRecord[]
): Promise<boolean> {
  const state = spaceContinuity.get(spaceId)?.value;
  if (!state || rendered.length === 0) return true;
  const signature = `${state.seen.state_version}:${JSON.stringify(rendered)}`;
  if (acknowledging.get(spaceId) === signature) return true;
  acknowledging.set(spaceId, signature);
  try {
    const seen = await acknowledgeSpaceContinuity(spaceId, {
      expected_state_version: state.seen.state_version,
      rendered
    });
    spaceContinuity.land(spaceId, () => ({ value: { ...state, seen }, phase: "ready" }));
    await refreshSpaceContinuity(spaceId);
    return true;
  } catch (error) {
    reportActionFailure("Seen state save", error, { context: { spaceId } });
    if (isApiStatus(error, 409)) await refreshSpaceContinuity(spaceId);
    return false;
  } finally {
    if (acknowledging.get(spaceId) === signature) acknowledging.delete(spaceId);
  }
}
