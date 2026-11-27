import {
  fetchSpaceDetail as fetchSpaceDetailApi,
  fetchSpacesOverview as fetchSpacesOverviewApi,
  savePinnedSpaces
} from "@/api/spaces";
import { listSpacesApi } from "@/api/sessions";
import { getState } from "@/stores";
import { archivedSpacesRemote } from "@/stores/server-lists";
import { retryWhenServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { fetchLatestQuery } from "@/lib/data/queryClient";

let latestOverviewRequestId = 0;

const detailVersions = new Map<string, number>();

export async function refreshSpaceRecords(invalidate = false): Promise<void> {
  const load = async () => {
    const before = getState().spaces.recordsById;
    const records = await listSpacesApi();
    if (getState().spaces.recordsById !== before) {
      void refreshSpaceRecords(true);
      return null;
    }
    getState().setSpaceRecords(records);
    return records;
  };
  await fetchLatestQuery(["spaces", "records"], load, invalidate);
}

export async function pinSpaces(spaceIds: readonly string[]): Promise<void> {
  const overview = getState().spaces.overview;
  if (overview !== null) {
    const position = new Map(spaceIds.map((id, index) => [id, index]));
    const pinned = spaceIds.flatMap((id) => overview.spaces.filter((space) => space.key === id));
    const rest = overview.spaces.filter((space) => !position.has(space.key));
    getState().spacesOverviewLoaded({
      ...overview,
      spaces: [
        ...pinned.map((space) => ({ ...space, pinned: true })),
        ...rest.map((space) => ({ ...space, pinned: false }))
      ]
    });
  }
  try {
    const saved = await savePinnedSpaces(spaceIds);
    latestOverviewRequestId += 1;
    getState().spacesOverviewLoaded(saved);
  } catch (error) {
    void fetchSpacesOverview();
    throw error;
  }
}

export function fetchSpacesOverview(): Promise<boolean> {
  return fetchLatestQuery(["spaces", "overview"], () => loadOverview()).catch(() => false);
}

async function loadOverview(): Promise<boolean> {
  const requestId = ++latestOverviewRequestId;
  if (!getState().spaces.overview) getState().setSpacesOverviewPhase("loading");
  try {
    const overview = await fetchSpacesOverviewApi();
    if (requestId !== latestOverviewRequestId) return false;
    getState().spacesOverviewLoaded(overview);
    const changed = () => {
      const { recordsById, recordOrder } = getState().spaces;
      return (
        recordOrder.length !== overview.spaces.length ||
        overview.spaces.some((space) => {
          const record = recordsById[space.key];
          return !record || record.updated_at < space.updated_at;
        })
      );
    };
    if (changed()) {
      await refreshSpaceRecords();
      if (changed()) await refreshSpaceRecords(true);
    }
    return true;
  } catch {
    if (requestId !== latestOverviewRequestId) return false;
    if (serviceNotReady()) {
      retryWhenServiceReady({
        key: "spaces-overview",
        retry: () => void fetchSpacesOverview(),
        failed: () => getState().setSpacesOverviewPhase("error")
      });
      return false;
    }
    getState().setSpacesOverviewPhase("error");
    return false;
  }
}

export async function fetchSpaceDetail(key: string): Promise<boolean> {
  detailVersions.set(key, (detailVersions.get(key) ?? 0) + 1);
  const state = getState();
  if (state.spaces.detailPhaseByKey[key] !== LOAD_PHASE.error)
    state.setSpaceDetailPhase(key, "loading");
  await fetchLatestQuery(["spaces", "detail", key], async () => {
    const version = detailVersions.get(key);
    try {
      const detail = await fetchSpaceDetailApi(key);
      if (detailVersions.get(key) === version) getState().spaceDetailLoaded(detail);
      return detail;
    } catch {
      if (detailVersions.get(key) !== version) return null;
      if (serviceNotReady()) {
        retryWhenServiceReady({
          key: `space-detail:${key}`,
          retry: () => void fetchSpaceDetail(key),
          failed: () => getState().setSpaceDetailPhase(key, "error")
        });
        return null;
      }
      getState().setSpaceDetailPhase(key, "error");
      return null;
    }
  });
  return getState().spaces.detailPhaseByKey[key] === LOAD_PHASE.ready;
}

export async function refreshOpenSpaceDetail(): Promise<void> {
  const key = getState().spaces.openSpaceKey;
  if (key) await fetchSpaceDetail(key);
}

export async function refreshSpaces(): Promise<void> {
  await refreshSpaceRecords(true);
}

export async function fetchArchivedSpaces(): Promise<void> {
  if (!getState().connected) return;
  await archivedSpacesRemote.read();
}
