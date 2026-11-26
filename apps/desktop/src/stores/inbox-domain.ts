import { INBOX_READ_MARK } from "@/lib/protocolValues/states";
import type { InboxGroup, InboxItem, InboxView } from "@/api/inbox";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type InboxPhase =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

export interface InboxDomainState {
  view: InboxView | null;
  phase: InboxPhase;
}

export function createInboxDomainState(): InboxDomainState {
  return { view: null, phase: "idle" };
}

export function reduceInboxLoaded(state: InboxDomainState, view: InboxView): InboxDomainState {
  return { ...state, view, phase: "ready" };
}

export function reduceInboxPhase(state: InboxDomainState, phase: InboxPhase): InboxDomainState {
  return { ...state, phase };
}

export function reduceInboxMarkedRead(
  state: InboxDomainState,
  keys: string[] | null,
  readAt: string
): InboxDomainState {
  const view = state.view;
  if (!view) return state;
  const targeted = keys === null ? null : new Set(keys);
  let clearedCounted = 0;

  const mark = (item: InboxItem): InboxItem => {
    if (!item.unread) return item;
    if (targeted !== null && !targeted.has(item.key)) return item;
    if (item.counted) clearedCounted += 1;
    return { ...item, unread: false, read_mark: { kind: INBOX_READ_MARK.marked, read_at: readAt } };
  };

  const groups: InboxGroup[] = view.groups.map((group) => ({
    ...group,
    items: group.items.map(mark)
  }));

  return {
    ...state,
    view: {
      ...view,
      groups,
      unread_count: keys === null ? 0 : Math.max(0, view.unread_count - clearedCounted)
    }
  };
}

export function reduceInboxDismissed(
  state: InboxDomainState,
  keys: string[] | null
): InboxDomainState {
  const view = state.view;
  if (!view) return state;
  if (keys === null) {
    return {
      ...state,
      view: { ...view, groups: [], count: 0, unread_count: 0, total_items: 0, truncated: false }
    };
  }
  const targeted = new Set(keys);
  let removedCounted = 0;
  let removedUnreadCounted = 0;
  let removed = 0;

  const groups: InboxGroup[] = view.groups
    .map((group) => {
      const items = group.items.filter((item) => {
        if (!targeted.has(item.key)) return true;
        removed += 1;
        if (item.counted) {
          removedCounted += 1;
          if (item.unread) removedUnreadCounted += 1;
        }
        return false;
      });
      return { ...group, items, count: items.filter((item) => item.counted).length };
    })
    .filter((group) => group.items.length > 0);

  return {
    ...state,
    view: {
      ...view,
      groups,
      count: Math.max(0, view.count - removedCounted),
      unread_count: Math.max(0, view.unread_count - removedUnreadCounted),
      total_items: Math.max(0, view.total_items - removed)
    }
  };
}
