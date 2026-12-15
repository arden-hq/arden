import { type TourRequest, TOUR_REQUEST } from "@/actions/tour";

export type TourAnchor =
  | "spaces"
  | "create"
  | "search"
  | "space-pill"
  | "tasks-pill"
  | "composer"
  | "app-menu";

interface StopDef {
  readonly anchor: TourAnchor;
  readonly title: string;
  readonly body: string;
}

const STOP_BY_ANCHOR: Readonly<Record<TourAnchor, StopDef>> = {
  spaces: {
    anchor: "spaces",
    title: "Spaces",
    body: "Your Spaces. Each one is a continuing conversation with its own Tasks, Memory, and Rules."
  },
  create: {
    anchor: "create",
    title: "New Space",
    body: "Start a dedicated Space for a project or ongoing area of work."
  },
  search: {
    anchor: "search",
    title: "Search & commands",
    body: "Press ⌘K to jump anywhere, switch models, or change approval mode."
  },
  "space-pill": {
    anchor: "space-pill",
    title: "Space panel",
    body: "Open this Space’s panel for instructions, Tasks, Automations, and Proactivity (Notify, Prepare, or Act)."
  },
  "tasks-pill": {
    anchor: "tasks-pill",
    title: "Active Tasks",
    body: "See background Tasks running or asking for input in this Space."
  },
  composer: {
    anchor: "composer",
    title: "Message Arden",
    body: "Write here, attach files, or dictate. Type / for Commands and Skills, or @ to reference pages and chats."
  },
  "app-menu": {
    anchor: "app-menu",
    title: "Arden menu",
    body: "Open this menu for Automations, Memory, theme, updates, and Settings."
  }
};

export const TOUR_STOPS_BY_REQUEST: Readonly<Record<TourRequest, readonly TourAnchor[]>> = {
  [TOUR_REQUEST.all]: [
    "spaces",
    "create",
    "search",
    "space-pill",
    "tasks-pill",
    "composer",
    "app-menu"
  ],
  [TOUR_REQUEST.spaces]: ["spaces", "create", "space-pill"],
  [TOUR_REQUEST.tasks]: ["space-pill", "tasks-pill"],
  [TOUR_REQUEST.composer]: ["composer", "search"],
  [TOUR_REQUEST.menu]: ["app-menu"]
};

export interface TourStop {
  readonly key: TourAnchor;
  readonly anchor: TourAnchor;
  readonly title: string;
  readonly body: string;
  readonly n: number;
  readonly total: number;
}

export type TourState =
  | { readonly kind: "closed" }
  | { readonly kind: "open"; readonly stops: readonly TourStop[]; readonly index: number };

export const TOUR_CLOSED: TourState = { kind: "closed" };

export type TourTargets = (anchor: TourAnchor) => { readonly name: string | undefined } | undefined;

export function buildTourStops(request: TourRequest, targets: TourTargets): TourStop[] {
  const anchors = TOUR_STOPS_BY_REQUEST[request];
  const present = anchors.flatMap((anchor) =>
    targets(anchor) === undefined ? [] : [STOP_BY_ANCHOR[anchor]]
  );
  return present.map((def, index) => ({
    key: def.anchor,
    anchor: def.anchor,
    title: def.title,
    body: def.body,
    n: index + 1,
    total: present.length
  }));
}

export type TourAction =
  | { readonly type: "start"; readonly stops: readonly TourStop[] }
  | { readonly type: "next" }
  | { readonly type: "back" }
  | { readonly type: "skip" }
  | { readonly type: "retarget"; readonly stops: readonly TourStop[] };

export function reduceTour(state: TourState, action: TourAction): TourState {
  switch (action.type) {
    case "start":
      return action.stops.length === 0
        ? TOUR_CLOSED
        : { kind: "open", stops: action.stops, index: 0 };
    case "skip":
      return TOUR_CLOSED;
    case "next":
      if (state.kind === "closed") return state;
      return state.index + 1 >= state.stops.length
        ? TOUR_CLOSED
        : { ...state, index: state.index + 1 };
    case "back":
      if (state.kind === "closed" || state.index === 0) return state;
      return { ...state, index: state.index - 1 };
    case "retarget": {
      if (state.kind === "closed") return state;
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
  return state.index + 1 >= state.stops.length ? "Done" : "Next";
}
