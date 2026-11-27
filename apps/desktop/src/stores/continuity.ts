import { useQuery } from "@tanstack/react-query";
import {
  acknowledgeSpaceContinuity,
  fetchSpaceContinuity,
  type SpaceContinuityStateResponse,
  type RenderedContinuityRecord
} from "@/api/continuity";
import { isApiStatus } from "@/api/core";
import { type RemoteEntry } from "@/lib/data/loadView";
import {
  fetchLatestQuery,
  queryClient,
  readWhenServiceReady,
  remoteEntryOf
} from "@/lib/data/queryClient";
import { reportActionFailure } from "@/lib/format/actionFailure";

export type SpaceContinuityEntry = RemoteEntry<SpaceContinuityStateResponse | null>;

const continuityKey = (spaceId: string | null) => ["continuity", spaceId] as const;

const readContinuity = (spaceId: string, signal?: AbortSignal) =>
  readWhenServiceReady(() => fetchSpaceContinuity(spaceId), signal);

const acknowledging = new Map<string, string>();

export function refreshSpaceContinuity(spaceId: string): Promise<void> {
  return fetchLatestQuery(continuityKey(spaceId), ({ signal }) =>
    readContinuity(spaceId, signal)
  ).then(
    () => undefined,
    () => undefined
  );
}

export function useSpaceContinuity(spaceId: string | null): SpaceContinuityEntry | null {
  const result = useQuery(
    {
      queryKey: continuityKey(spaceId),
      queryFn: ({ signal }) => {
        if (spaceId === null) throw new Error("Missing spaceId");
        return readContinuity(spaceId, signal);
      },
      enabled: spaceId !== null,
      staleTime: Infinity
    },
    queryClient
  );
  return spaceId === null
    ? null
    : remoteEntryOf(result.data, result.isError, result.error, result.isFetching);
}

export async function acknowledgeContinuity(
  spaceId: string,
  rendered: readonly RenderedContinuityRecord[]
): Promise<boolean> {
  const state = queryClient.getQueryData<SpaceContinuityStateResponse>(continuityKey(spaceId));
  if (!state || rendered.length === 0) return true;
  const signature = `${state.seen.state_version}:${JSON.stringify(rendered)}`;
  if (acknowledging.get(spaceId) === signature) return true;
  acknowledging.set(spaceId, signature);
  try {
    const seen = await acknowledgeSpaceContinuity(spaceId, {
      expected_state_version: state.seen.state_version,
      rendered
    });
    queryClient.setQueryData<SpaceContinuityStateResponse>(continuityKey(spaceId), {
      ...state,
      seen
    });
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
