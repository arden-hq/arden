import type { SpaceDetail, SpacesOverview } from "@/api/spaces";
import type { Space } from "@/api/types";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type SpacesLoadPhase =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

export interface SpacesDomainState {
  recordsById: Record<string, Space>;
  recordOrder: string[];
  overview: SpacesOverview | null;
  detailByKey: Record<string, SpaceDetail>;
  detailPhaseByKey: Record<string, SpacesLoadPhase>;
  openSpaceKey: string | null;
  overviewPhase: SpacesLoadPhase;
}

export function createSpacesDomainState(): SpacesDomainState {
  return {
    overview: null,
    recordsById: {},
    recordOrder: [],
    detailByKey: {},
    detailPhaseByKey: {},
    openSpaceKey: null,
    overviewPhase: "idle"
  };
}

export function reduceRecordsLoaded(state: SpacesDomainState, records: Space[]): SpacesDomainState {
  return {
    ...state,
    recordsById: Object.fromEntries(records.map((record) => [record.space_id, record])),
    recordOrder: records.map((record) => record.space_id)
  };
}

export function reduceRecordUpserted(state: SpacesDomainState, record: Space): SpacesDomainState {
  const exists = Boolean(state.recordsById[record.space_id]);
  const overview = state.overview
    ? {
        ...state.overview,
        spaces: state.overview.spaces.map((space) =>
          space.key === record.space_id
            ? {
                ...space,
                title: record.name,
                page_path: record.page_path,
                updated_at: record.updated_at
              }
            : space
        )
      }
    : null;
  const detail = state.detailByKey[record.space_id];
  const detailByKey = detail
    ? {
        ...state.detailByKey,
        [record.space_id]: {
          ...detail,
          title: record.name,
          page_path: record.page_path
        }
      }
    : state.detailByKey;
  return {
    ...state,
    recordsById: { ...state.recordsById, [record.space_id]: record },
    recordOrder: exists ? state.recordOrder : [record.space_id, ...state.recordOrder],
    overview,
    detailByKey
  };
}

export function reduceRecordArchived(state: SpacesDomainState, spaceId: string): SpacesDomainState {
  const recordsById = { ...state.recordsById };
  const detailByKey = { ...state.detailByKey };
  delete recordsById[spaceId];
  delete detailByKey[spaceId];
  return {
    ...state,
    recordsById,
    recordOrder: state.recordOrder.filter((id) => id !== spaceId),
    overview: state.overview
      ? {
          ...state.overview,
          spaces: state.overview.spaces.filter((space) => space.key !== spaceId),
          unseen: state.overview.unseen.filter((entry) => entry.space_id !== spaceId)
        }
      : null,
    detailByKey,
    openSpaceKey: state.openSpaceKey === spaceId ? null : state.openSpaceKey
  };
}

export function reduceOverviewLoaded(
  state: SpacesDomainState,
  overview: SpacesOverview
): SpacesDomainState {
  return {
    ...state,
    overview,
    overviewPhase: "ready"
  };
}

export function reduceDetailLoaded(
  state: SpacesDomainState,
  detail: SpaceDetail
): SpacesDomainState {
  return {
    ...state,
    detailByKey: { ...state.detailByKey, [detail.key]: detail },
    detailPhaseByKey: { ...state.detailPhaseByKey, [detail.key]: "ready" }
  };
}

export function reduceOverviewPhase(
  state: SpacesDomainState,
  phase: SpacesLoadPhase
): SpacesDomainState {
  return { ...state, overviewPhase: phase };
}

export function reduceDetailPhase(
  state: SpacesDomainState,
  key: string,
  phase: SpacesLoadPhase
): SpacesDomainState {
  return {
    ...state,
    detailPhaseByKey: { ...state.detailPhaseByKey, [key]: phase }
  };
}

export function reduceOpenSpace(state: SpacesDomainState, key: string | null): SpacesDomainState {
  return {
    ...state,
    openSpaceKey: key
  };
}
