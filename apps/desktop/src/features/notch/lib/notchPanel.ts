export type NotchPanel =
  | { readonly kind: "closed" }
  | { readonly kind: "list" }
  | {
      readonly kind: "card";
      readonly place: string;
      readonly chat: boolean;
      readonly notice?: true;
      readonly session?: string;
    }
  | { readonly kind: "ask"; readonly key: string; readonly met: boolean };

interface NotchPeek {
  readonly id: string;
  readonly place: string | undefined;
  readonly session?: string;
  readonly failed: boolean;
}

export interface NotchPanelState {
  readonly panel: NotchPanel;
  readonly over: boolean;
  readonly resting: boolean;
  readonly typing: boolean;
  readonly waiting: readonly string[];
  readonly seen: readonly string[];
  readonly focus: string | undefined;
  readonly peek: NotchPeek | undefined;
}

export type NotchPanelEvent =
  | { readonly type: "pointer"; readonly over: true; readonly empty: boolean }
  | { readonly type: "pointer"; readonly over: false }
  | { readonly type: "open"; readonly working: readonly string[] }
  | { readonly type: "lingered" }
  | { readonly type: "asks"; readonly keys: readonly string[] }
  | { readonly type: "finished"; readonly peek: NotchPeek; readonly opens: boolean }
  | { readonly type: "peek-elapsed"; readonly id: string }
  | { readonly type: "notice-elapsed" }
  | { readonly type: "focus"; readonly place: string }
  | { readonly type: "open-place"; readonly place: string }
  | { readonly type: "show-chat" }
  | { readonly type: "back" }
  | { readonly type: "close" }
  | { readonly type: "settled"; readonly key: string; readonly peek: NotchPeek | undefined }
  | { readonly type: "typing"; readonly on: boolean };

const CLOSED: NotchPanel = { kind: "closed" };

export const NOTCH_PANEL_START: NotchPanelState = {
  panel: CLOSED,
  over: false,
  resting: false,
  typing: false,
  waiting: [],
  seen: [],
  focus: undefined,
  peek: undefined
};

export const REST_MS = 300;
export const LINGER_MS = 140;
export const PEEK_MS = 3200;
export const NOTICE_MS = 4500;
export const SETTLE_MS = 420;

const LIST: NotchPanel = { kind: "list" };

export function notchPanelReducer(state: NotchPanelState, event: NotchPanelEvent): NotchPanelState {
  const { panel } = state;
  switch (event.type) {
    case "pointer": {
      if (!event.over) return { ...state, over: false, resting: false };
      if (panel.kind === "ask") return { ...state, over: true, panel: { ...panel, met: true } };
      if (panel.kind === "card" && panel.notice === true)
        return {
          ...state,
          over: true,
          panel: {
            kind: "card",
            place: panel.place,
            chat: panel.chat,
            ...(panel.session === undefined ? {} : { session: panel.session })
          }
        };
      if (panel.kind !== "closed") return { ...state, over: true };
      return event.empty ? state : { ...state, over: true, resting: true };
    }
    case "open": {
      if (panel.kind !== "closed") return state;
      const opened = { ...state, resting: false, peek: undefined };
      const ask = state.waiting[0];
      if (ask !== undefined)
        return { ...opened, seen: seenWith(state.seen, ask), panel: askOf(ask, state.over) };
      const place =
        state.focus !== undefined && event.working.includes(state.focus)
          ? state.focus
          : event.working[0];
      if (place === undefined) return { ...opened, panel: LIST };
      return { ...opened, focus: place, panel: { kind: "card", place, chat: false } };
    }
    case "lingered":
      return state.over || state.typing || !leavesWithPointer(panel)
        ? state
        : { ...state, panel: CLOSED };
    case "asks": {
      const seen = state.seen.filter((key) => event.keys.includes(key));
      const listed = { ...state, waiting: event.keys, seen };
      if (panel.kind === "ask") {
        if (event.keys.includes(panel.key)) return listed;
        const next = event.keys[0];
        return next === undefined
          ? { ...listed, panel: CLOSED }
          : { ...listed, seen: seenWith(seen, next), panel: askOf(next, state.over) };
      }
      const fresh = event.keys.find((key) => !seen.includes(key));
      if (fresh === undefined || state.typing) return listed;
      return {
        ...listed,
        peek: undefined,
        seen: seenWith(seen, fresh),
        panel: askOf(fresh, state.over)
      };
    }
    case "finished": {
      if (!event.opens || panel.kind !== "closed") return state;
      const { place } = event.peek;
      if (place === undefined || state.typing) return { ...state, peek: event.peek };
      return {
        ...state,
        peek: event.peek,
        panel: {
          kind: "card",
          place,
          chat: false,
          notice: true,
          ...(event.peek.session === undefined ? {} : { session: event.peek.session })
        }
      };
    }
    case "notice-elapsed":
      return panel.kind === "card" && panel.notice === true && !state.over && !state.typing
        ? { ...state, panel: CLOSED }
        : state;
    case "peek-elapsed":
      return state.peek?.id === event.id ? { ...state, peek: undefined } : state;
    case "focus":
      return {
        ...state,
        focus: event.place,
        panel: { kind: "card", place: event.place, chat: false }
      };
    case "open-place":
      return {
        ...state,
        focus: event.place,
        panel: { kind: "card", place: event.place, chat: true }
      };
    case "show-chat":
      return panel.kind === "card" ? { ...state, panel: { ...panel, chat: true } } : state;
    case "back":
      return { ...state, panel: LIST };
    case "close":
      return { ...state, typing: false, panel: CLOSED };
    case "settled": {
      const waiting = state.waiting.filter((key) => key !== event.key);
      if (panel.kind !== "ask" || panel.key !== event.key) return { ...state, waiting };
      return { ...state, waiting, typing: false, panel: CLOSED, peek: event.peek ?? state.peek };
    }
    case "typing": {
      if (event.on) return { ...state, typing: true };
      const leaves = !state.over && leavesWithPointer(panel);
      return { ...state, typing: false, panel: leaves ? CLOSED : panel };
    }
  }
}

const askOf = (key: string, met: boolean): NotchPanel => ({ kind: "ask", key, met });

const leavesWithPointer = (panel: NotchPanel): boolean =>
  panel.kind === "list" ||
  (panel.kind === "card" && panel.notice !== true) ||
  (panel.kind === "ask" && panel.met);

const seenWith = (seen: readonly string[], key: string): readonly string[] =>
  seen.includes(key) ? seen : [...seen, key];
