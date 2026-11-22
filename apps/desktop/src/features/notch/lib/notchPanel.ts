/** What the notch shows below its bar. A place is named by its key (`notchView`). */
export type NotchPanel =
  | { readonly kind: "closed" }
  /** Nothing runs: every place, by name. */
  | { readonly kind: "list" }
  /**
   * One place: the short card, or its whole chat. `notice`: it opened by itself because work
   * there ended, like a notification; it closes after `NOTICE_MS` unless the pointer comes on it.
   */
  | {
      readonly kind: "card";
      readonly place: string;
      readonly chat: boolean;
      readonly notice?: true;
      readonly session?: string;
    }
  /**
   * `met`: the pointer has been on the card, so it closes when the pointer leaves, as any
   * card does. A card that opened by itself and was never touched stays.
   */
  | { readonly kind: "ask"; readonly key: string; readonly met: boolean };

/** Work that just ended, shown on the closed notch for a moment: a check, or an exclamation mark. */
interface NotchPeek {
  readonly id: string;
  readonly place: string | undefined;
  readonly session?: string;
  readonly failed: boolean;
}

export interface NotchPanelState {
  readonly panel: NotchPanel;
  readonly over: boolean;
  /**
   * The pointer came onto the closed notch and stays: it opens after `REST_MS`. A notch that
   * closes under a pointer that has not moved is not rested on, so it does not open again.
   */
  readonly resting: boolean;
  /** A field in the notch has the keys. */
  readonly typing: boolean;
  /** The asks the engine lists now, in its order. */
  readonly waiting: readonly string[];
  /** Asks the notch has already opened for; it opens once for each. */
  readonly seen: readonly string[];
  /** The working place the owner looked at last. */
  readonly focus: string | undefined;
  readonly peek: NotchPeek | undefined;
}

export type NotchPanelEvent =
  /** `empty`: there is no place to list, so there is nothing for the pointer to open. */
  | { readonly type: "pointer"; readonly over: true; readonly empty: boolean }
  | { readonly type: "pointer"; readonly over: false }
  /** The pointer has rested on the closed body for `REST_MS`, or pressed it. `working`: the places that work now. */
  | { readonly type: "open"; readonly working: readonly string[] }
  /** `LINGER_MS` after the pointer left. */
  | { readonly type: "lingered" }
  /** The asks the engine lists now. */
  | { readonly type: "asks"; readonly keys: readonly string[] }
  /** Work ended. `opens` is the engine's rule for telling the owner. */
  | { readonly type: "finished"; readonly peek: NotchPeek; readonly opens: boolean }
  /** `PEEK_MS` after a peek began. */
  | { readonly type: "peek-elapsed"; readonly id: string }
  /** `NOTICE_MS` after a card opened by itself for ended work. */
  | { readonly type: "notice-elapsed" }
  /** A tab: that working place becomes the card. */
  | { readonly type: "focus"; readonly place: string }
  /** A list row: that place's whole chat. */
  | { readonly type: "open-place"; readonly place: string }
  /** The short card's tile, or a message sent from it: the whole chat. */
  | { readonly type: "show-chat" }
  | { readonly type: "back" }
  /** Escape, or the chat was opened in Arden. */
  | { readonly type: "close" }
  /** The owner answered an ask here. `peek`: a sent approval confirms with the check. */
  | { readonly type: "settled"; readonly key: string; readonly peek: NotchPeek | undefined }
  | { readonly type: "typing"; readonly on: boolean };

export const NOTCH_PANEL_START: NotchPanelState = {
  panel: { kind: "closed" },
  over: false,
  resting: false,
  typing: false,
  waiting: [],
  seen: [],
  focus: undefined,
  peek: undefined
};

/**
 * The approved demo's timing (research/aside/notch-demo), boring.notch's rule: the notch
 * opens only after the pointer has rested on it, so a pointer that crosses it on the way
 * to the menu bar opens nothing; a press opens it at once; it closes a moment after the
 * pointer leaves.
 */
export const REST_MS = 300;
export const LINGER_MS = 140;
/** How long the closed notch shows that work ended. */
export const PEEK_MS = 3200;
/** How long the card that opened for ended work stays when the pointer never comes on it. */
export const NOTICE_MS = 4500;
/** How long a picked answer stays on the card before it closes. */
export const SETTLE_MS = 420;

const CLOSED = { kind: "closed" } as const;
const LIST = { kind: "list" } as const;

/**
 * The notch opens by itself for a new ask, and for work that ended, which the engine would
 * tell the owner (`opens`): then the place's short card shows Arden's last line for a
 * moment, like a notification, and closes by itself. Never for progress. An ask
 * stays until it is answered or gone, or until the owner puts it away: with Escape, or by
 * bringing the pointer onto the card and away again (the notch window never has the
 * keyboard unless a field in it is typed in, so the pointer is the one way that always
 * works). While an ask waits, opening the notch shows it.
 */
export function notchPanelReducer(state: NotchPanelState, event: NotchPanelEvent): NotchPanelState {
  const { panel } = state;
  switch (event.type) {
    case "pointer": {
      if (!event.over) return { ...state, over: false, resting: false };
      if (panel.kind === "ask") return { ...state, over: true, panel: { ...panel, met: true } };
      // The pointer met a card that opened by itself: it is now a card like any other.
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
      // On a closed notch with nothing to list the pointer finds nothing.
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
        // The shown ask is gone: the next one that waits takes its place.
        const next = event.keys[0];
        return next === undefined
          ? { ...listed, panel: CLOSED }
          : { ...listed, seen: seenWith(seen, next), panel: askOf(next, state.over) };
      }
      const fresh = event.keys.find((key) => !seen.includes(key));
      // A new ask waits while the owner types.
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
      // While the owner types somewhere it stays a signal on the closed notch.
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

/** A card the owner opened or touched closes when the pointer leaves it. */
const leavesWithPointer = (panel: NotchPanel): boolean =>
  panel.kind === "list" ||
  (panel.kind === "card" && panel.notice !== true) ||
  (panel.kind === "ask" && panel.met);

const seenWith = (seen: readonly string[], key: string): readonly string[] =>
  seen.includes(key) ? seen : [...seen, key];
