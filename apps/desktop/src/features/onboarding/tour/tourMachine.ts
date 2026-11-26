import type { ValueTable } from "@/lib/valueTable";
import { type TourRequest, TOUR_REQUEST } from "@/actions/tour";

export type TourAnchor =
  | "spaces"
  | "automations"
  | "memory"
  | "create"
  | "space"
  | "composer"
  | "prompts"
  | "settings";

type TourGroupId = "getting_around" | "your_work" | "talking" | "you" | "can_do";

interface StopDef {
  readonly anchor: TourAnchor;
  readonly title: string | undefined;
  readonly body: string;
}

interface GroupDef {
  readonly id: TourGroupId;
  readonly name: string;
  readonly stops: readonly StopDef[];
}

const stop = (anchor: TourAnchor, title: string | undefined, body: string): StopDef => ({
  anchor,
  title,
  body
});

const TOUR_GROUPS: readonly GroupDef[] = [
  {
    id: "getting_around",
    name: "Getting around",
    stops: [
      stop("spaces", "Spaces", "Your Spaces, and the chats that aren't in one yet."),
      stop(
        "automations",
        "Automations",
        "In the Arden menu. Things that run on a schedule, or when something happens."
      ),
      stop(
        "memory",
        "Memory",
        "In the Arden menu. What I know about you. Edit or archive any of it."
      ),
      stop("create", "New Space", "Starts a new Space, one place for one conversation.")
    ]
  },
  {
    id: "your_work",
    name: "Your task",
    stops: [
      stop(
        "space",
        undefined,
        "The Space your task is in. Its mark moves while it works; open it to see the task."
      )
    ]
  },
  {
    id: "talking",
    name: "Talking to Arden",
    stops: [
      stop("composer", "Composer", "Write to me here. Enter sends."),
      stop(
        "prompts",
        "Saved prompts",
        "Type / to pick one: your own, or ones that come with Arden."
      )
    ]
  },
  {
    id: "you",
    name: "You",
    stops: [
      stop(
        "memory",
        "Memory",
        "In the Arden menu. What I know about you. Edit or archive any of it."
      ),
      stop(
        "settings",
        "Settings",
        "In this menu: your ChatGPT plan, your data, and what I'm allowed to do."
      )
    ]
  },
  {
    id: "can_do",
    name: "What Arden can do",
    stops: [
      stop(
        "automations",
        "Automations",
        "In the Arden menu. I run things on a schedule and report back, like a check every Monday."
      ),
      stop("memory", "Memory", "In the Arden menu. What I remember about you and your work.")
    ]
  }
];

export interface TourStop {
  readonly key: string;
  readonly group: TourGroupId;
  readonly groupName: string;
  readonly anchor: TourAnchor;
  readonly title: string;
  readonly body: string;
  readonly n: number;
  readonly total: number;
}

export type TourState =
  | { readonly kind: "closed" }
  | { readonly kind: "open"; readonly stops: readonly TourStop[]; readonly index: number };

export const TOUR_STATE_KIND: ValueTable<TourState["kind"]> = { open: "open", closed: "closed" };

export const TOUR_CLOSED: TourState = { kind: "closed" };

export type TourTargets = (anchor: TourAnchor) => { readonly name: string | undefined } | undefined;

export function buildTourStops(request: TourRequest, targets: TourTargets): TourStop[] {
  const groups =
    request === TOUR_REQUEST.all ? TOUR_GROUPS : TOUR_GROUPS.filter((g) => g.id === request);
  return groups.flatMap((group) => {
    const present = group.stops.flatMap((def) => {
      const target = targets(def.anchor);
      const title = def.title ?? target?.name;
      return target === undefined || title === undefined ? [] : [{ def, title }];
    });
    return present.map(({ def, title }, index) => ({
      key: `${group.id}:${def.anchor}`,
      group: group.id,
      groupName: group.name,
      anchor: def.anchor,
      title,
      body: def.body,
      n: index + 1,
      total: present.length
    }));
  });
}

export type TourAction =
  | { readonly type: "start"; readonly stops: readonly TourStop[] }
  | { readonly type: "next" }
  | { readonly type: "back" }
  | { readonly type: "skip" }
  | { readonly type: "goto_group"; readonly group: TourGroupId }
  | { readonly type: "retarget"; readonly stops: readonly TourStop[] };

const TOUR_ACTION_TYPE: ValueTable<TourAction["type"]> = {
  next: "next",
  start: "start",
  back: "back",
  skip: "skip",
  gotoGroup: "goto_group",
  retarget: "retarget"
};

export function reduceTour(state: TourState, action: TourAction): TourState {
  switch (action.type) {
    case TOUR_ACTION_TYPE.start:
      return action.stops.length === 0
        ? TOUR_CLOSED
        : { kind: "open", stops: action.stops, index: 0 };
    case TOUR_ACTION_TYPE.skip:
      return TOUR_CLOSED;
    case TOUR_ACTION_TYPE.next:
      if (state.kind === TOUR_STATE_KIND.closed) return state;
      return state.index + 1 >= state.stops.length
        ? TOUR_CLOSED
        : { ...state, index: state.index + 1 };
    case TOUR_ACTION_TYPE.back:
      if (state.kind === TOUR_STATE_KIND.closed || state.index === 0) return state;
      return { ...state, index: state.index - 1 };
    case TOUR_ACTION_TYPE.gotoGroup: {
      if (state.kind === TOUR_STATE_KIND.closed) return state;
      const index = state.stops.findIndex((s) => s.group === action.group);
      return index < 0 ? state : { ...state, index };
    }
    case TOUR_ACTION_TYPE.retarget: {
      if (state.kind === TOUR_STATE_KIND.closed) return state;
      if (action.stops.length === 0) return TOUR_CLOSED;
      const current = state.stops[state.index]?.key;
      const same = action.stops.findIndex((s) => s.key === current);
      return {
        kind: "open",
        stops: action.stops,
        index: same >= 0 ? same : Math.min(state.index, action.stops.length - 1)
      };
    }
  }
}

export function tourNextLabel(state: Extract<TourState, { kind: "open" }>): string {
  const following = state.stops[state.index + 1];
  if (following === undefined) return "Done";
  const current = state.stops[state.index];
  return following.group === current?.group ? "Next" : `Next: ${following.groupName}`;
}
