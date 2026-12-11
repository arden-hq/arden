import { isRecord } from "@arden-hq/std/json";

type AsideAudioMode = "mic" | "both";
type AsideListenPhase = "off" | "listening" | "stopped";
type AsideAnchorEdge = "top" | "bottom";

interface AsideTranscriptLine {
  readonly seq: number;
  readonly atMs: number;
  readonly channel: "me" | "them";
  readonly text: string;
  readonly partial: boolean;
}

interface AsideScreenAttachment {
  readonly image?: { readonly media_type: "image/jpeg" | "image/png"; readonly data: string };
  readonly app_name?: string;
  readonly window_title?: string;
}

interface AsideAnswerData {
  readonly text: string;
  readonly sessionId: string | undefined;
  readonly used: readonly string[];
  readonly jobs: readonly string[];
  readonly handedOff: boolean;
}

interface AsideTurn {
  readonly id: string;
  readonly prompt?: string;
  readonly text: string;
  readonly jobs: readonly string[];
  readonly streaming: boolean;
}

export type AsideTab = "transcript" | "arden";

interface AsideMainSurface {
  readonly kind: "main";
  readonly screen: AsideScreenAttachment | undefined;
  readonly screenAvailable: boolean;
  readonly includeScreen: boolean;
  readonly screenTouched: boolean;
  readonly thinking: boolean;
  readonly answer: AsideAnswerData | undefined;
  readonly streaming: boolean;
}

type AsideSurface =
  | { readonly kind: "none" }
  | AsideMainSurface
  | { readonly kind: "hold"; readonly spoken: string }
  | { readonly kind: "stopped"; readonly lines: number; readonly durationSec: number }
  | { readonly kind: "error"; readonly id: string; readonly message: string };

export interface AsidePanelState {
  readonly listen: AsideListenPhase;
  readonly mode: AsideAudioMode;
  readonly muted: boolean;
  readonly edge: AsideAnchorEdge;
  readonly manualSize: boolean;
  readonly listenIncludeScreen: boolean;
  readonly surface: AsideSurface;
  readonly transcript: readonly AsideTranscriptLine[];
  readonly turns: readonly AsideTurn[];
  readonly turnSeq: number;
  readonly activeTab: AsideTab;
  readonly wellOpen: boolean;
  readonly ardenUnread: boolean;
  readonly lastAnswer: AsideAnswerData | undefined;
  readonly errorId: string | undefined;
}

export type AsidePanelEvent =
  | {
      readonly type: "tap";
      readonly screen: AsideScreenAttachment | undefined;
      readonly screenAvailable?: boolean;
      readonly listen?: AsideListenPhase;
      readonly mode?: AsideAudioMode;
    }
  | { readonly type: "screen-ready"; readonly screen: AsideScreenAttachment | undefined }
  | { readonly type: "toggle-screen" }
  | { readonly type: "select-tab"; readonly tab: AsideTab }
  | { readonly type: "toggle-well" }
  | { readonly type: "muted"; readonly muted: boolean }
  | { readonly type: "transcript"; readonly lines: readonly AsideTranscriptLine[] }
  | { readonly type: "hold-start" }
  | { readonly type: "hold-transcript"; readonly text: string }
  | { readonly type: "hold-cancelled" }
  | { readonly type: "thinking"; readonly prompt?: string }
  | { readonly type: "answer-delta"; readonly delta: string }
  | { readonly type: "answer"; readonly answer: AsideAnswerData }
  | { readonly type: "clear-answer" }
  | { readonly type: "listen-started"; readonly mode: AsideAudioMode }
  | { readonly type: "listen-resumed"; readonly mode: AsideAudioMode }
  | { readonly type: "listen-stopped"; readonly lines: number; readonly durationSec: number }
  | { readonly type: "listen-finished" }
  | { readonly type: "error"; readonly id: string; readonly message: string }
  | { readonly type: "reopen-last" }
  | { readonly type: "anchor"; readonly edge: AsideAnchorEdge }
  | { readonly type: "sized"; readonly manual: boolean }
  | { readonly type: "toggle-close" }
  | { readonly type: "dismiss" };

const NONE: AsideSurface = { kind: "none" };

const EMPTY_MAIN: AsideMainSurface = {
  kind: "main",
  screen: undefined,
  screenAvailable: false,
  includeScreen: false,
  screenTouched: false,
  thinking: false,
  answer: undefined,
  streaming: false
};

export const ASIDE_PANEL_START: AsidePanelState = {
  listen: "off",
  mode: "both",
  muted: false,
  edge: "bottom",
  manualSize: false,
  listenIncludeScreen: false,
  surface: NONE,
  transcript: [],
  turns: [],
  turnSeq: 0,
  activeTab: "transcript",
  wellOpen: false,
  ardenUnread: false,
  lastAnswer: undefined,
  errorId: undefined
};

function currentMain(surface: AsideSurface): AsideMainSurface {
  return surface.kind === "main" ? surface : EMPTY_MAIN;
}

function liveTurn(state: AsidePanelState): AsideTurn | undefined {
  const last = state.turns[state.turns.length - 1];
  return last?.streaming === true ? last : undefined;
}

function replaceLast(
  turns: readonly AsideTurn[],
  next: (turn: AsideTurn) => AsideTurn
): readonly AsideTurn[] {
  const last = turns[turns.length - 1];
  return last === undefined ? turns : [...turns.slice(0, -1), next(last)];
}

function startTurn(
  state: AsidePanelState,
  prompt: string | undefined,
  text: string,
  streaming: boolean
): Pick<AsidePanelState, "turns" | "turnSeq"> {
  const trimmed = prompt?.trim() ?? "";
  const turn: AsideTurn = {
    id: `turn-${state.turnSeq + 1}`,
    ...(trimmed === "" ? {} : { prompt: trimmed }),
    text,
    jobs: [],
    streaming
  };
  return { turns: [...state.turns, turn], turnSeq: state.turnSeq + 1 };
}

function revealArden(
  state: AsidePanelState
): Pick<AsidePanelState, "activeTab" | "wellOpen" | "ardenUnread"> {
  if (state.listen !== "listening") {
    return { activeTab: state.activeTab, wellOpen: state.wellOpen, ardenUnread: false };
  }
  return { activeTab: "arden", wellOpen: true, ardenUnread: false };
}

function markUnread(state: AsidePanelState): boolean {
  return state.listen === "listening" && (state.activeTab !== "arden" || !state.wellOpen);
}

function settleTurns(turns: readonly AsideTurn[]): readonly AsideTurn[] {
  const last = turns[turns.length - 1];
  if (last?.streaming !== true) return turns;
  if (last.text === "") return turns.slice(0, -1);
  return replaceLast(turns, (turn) => ({ ...turn, streaming: false }));
}

function restingSurface(state: AsidePanelState): AsideSurface {
  if (state.listen === "listening") {
    const base = currentMain(state.surface);
    return {
      ...base,
      includeScreen: state.listenIncludeScreen,
      thinking: false,
      answer: undefined,
      streaming: false
    };
  }
  return NONE;
}

export function asidePanelReducer(state: AsidePanelState, event: AsidePanelEvent): AsidePanelState {
  switch (event.type) {
    case "tap": {
      const prev = currentMain(state.surface);
      const listen = event.listen ?? state.listen;
      const isListening = listen === "listening";
      const nextScreen = isListening ? (event.screen ?? prev.screen) : event.screen;
      const fresh = state.surface.kind === "none" && !isListening;
      const screenAvailable = nextScreen?.image !== undefined || event.screenAvailable === true;
      return {
        ...state,
        ...(fresh ? { turns: [], ardenUnread: false } : {}),
        listen,
        mode: event.mode ?? state.mode,
        errorId: undefined,
        surface: {
          ...prev,
          screen: nextScreen,
          screenAvailable: isListening ? prev.screenAvailable : screenAvailable,
          includeScreen: isListening ? state.listenIncludeScreen : screenAvailable,
          screenTouched: isListening ? prev.screenTouched : false,
          thinking: false
        }
      };
    }
    case "screen-ready": {
      if (state.surface.kind !== "main") return state;
      const hasImage = event.screen?.image !== undefined;
      if (state.listen === "listening") {
        if (event.screen === undefined) return state;
        return {
          ...state,
          surface: {
            ...state.surface,
            screen: event.screen,
            screenAvailable: hasImage,
            includeScreen: state.listenIncludeScreen
          }
        };
      }
      const includeScreen =
        state.surface.screenTouched && hasImage ? state.surface.includeScreen : hasImage;
      return {
        ...state,
        surface: {
          ...state.surface,
          screen: event.screen,
          screenAvailable: hasImage,
          includeScreen
        }
      };
    }
    case "toggle-screen": {
      if (
        state.surface.kind !== "main" ||
        (state.surface.screen?.image === undefined &&
          !state.surface.screenAvailable &&
          state.listen !== "listening")
      ) {
        return state;
      }
      const nextInclude = !state.surface.includeScreen;
      return {
        ...state,
        ...(state.listen === "listening" ? { listenIncludeScreen: nextInclude } : {}),
        surface: {
          ...state.surface,
          includeScreen: nextInclude,
          screenTouched: true
        }
      };
    }
    case "select-tab":
      return {
        ...state,
        activeTab: event.tab,
        wellOpen: true,
        ardenUnread: event.tab === "arden" ? false : state.ardenUnread
      };
    case "toggle-well":
      return {
        ...state,
        wellOpen: !state.wellOpen,
        ardenUnread: !state.wellOpen && state.activeTab === "arden" ? false : state.ardenUnread
      };
    case "muted":
      return state.muted === event.muted ? state : { ...state, muted: event.muted };
    case "transcript":
      return {
        ...state,
        transcript: event.lines
      };
    case "hold-start":
      return { ...state, errorId: undefined, surface: { kind: "hold", spoken: "" } };
    case "hold-transcript":
      if (state.surface.kind !== "hold") return state;
      return {
        ...state,
        surface: { kind: "hold", spoken: event.text }
      };
    case "hold-cancelled":
      return state.surface.kind === "hold" ? { ...state, surface: restingSurface(state) } : state;
    case "thinking": {
      const base = currentMain(state.surface);
      return {
        ...state,
        ...startTurn(
          { ...state, turns: settleTurns(state.turns) },
          event.prompt ?? (state.surface.kind === "hold" ? state.surface.spoken : undefined),
          "",
          true
        ),
        ...revealArden(state),
        errorId: undefined,
        surface: {
          ...base,
          ...(state.listen === "listening" ? { includeScreen: state.listenIncludeScreen } : {}),
          thinking: true,
          answer: undefined,
          streaming: false
        }
      };
    }
    case "answer-delta": {
      if (event.delta === "") return state;
      if (state.listen === "stopped" || state.surface.kind === "stopped") return state;
      const base = currentMain(state.surface);
      if (state.surface.kind === "main" && state.surface.streaming && state.surface.answer) {
        return {
          ...state,
          turns: liveTurn(state)
            ? replaceLast(state.turns, (turn) => ({ ...turn, text: turn.text + event.delta }))
            : state.turns,
          ardenUnread: state.ardenUnread || markUnread(state),
          surface: {
            ...state.surface,
            thinking: false,
            streaming: true,
            answer: {
              ...state.surface.answer,
              text: state.surface.answer.text + event.delta
            }
          }
        };
      }
      if (
        (state.surface.kind === "main" && state.surface.thinking) ||
        state.surface.kind === "hold"
      ) {
        const live = liveTurn(state);
        const turnPatch = live
          ? {
              turns: replaceLast(state.turns, (turn) => ({
                ...turn,
                text: turn.text + event.delta
              }))
            }
          : startTurn(
              state,
              state.surface.kind === "hold" ? state.surface.spoken : undefined,
              event.delta,
              true
            );
        return {
          ...state,
          ...turnPatch,
          ...(live ? { ardenUnread: state.ardenUnread || markUnread(state) } : revealArden(state)),
          errorId: undefined,
          surface: {
            ...base,
            ...(state.listen === "listening" ? { includeScreen: state.listenIncludeScreen } : {}),
            thinking: false,
            streaming: true,
            answer: {
              text: event.delta,
              sessionId: undefined,
              used: [],
              jobs: [],
              handedOff: false
            }
          }
        };
      }
      return state;
    }
    case "answer": {
      const base = currentMain(state.surface);
      const live = liveTurn(state);
      const settle = (turn: AsideTurn): AsideTurn => ({
        ...turn,
        text: event.answer.text,
        jobs: event.answer.jobs,
        streaming: false
      });
      const started = live
        ? state
        : startTurn(
            state,
            state.surface.kind === "hold" ? state.surface.spoken : undefined,
            "",
            true
          );
      if (state.listen === "stopped" || state.surface.kind === "stopped") {
        return {
          ...state,
          turnSeq: started.turnSeq,
          turns: replaceLast(started.turns, settle),
          lastAnswer: event.answer
        };
      }
      return {
        ...state,
        turnSeq: started.turnSeq,
        turns: replaceLast(started.turns, settle),
        ...(live === undefined
          ? revealArden(state)
          : { ardenUnread: state.ardenUnread || markUnread(state) }),
        errorId: undefined,
        lastAnswer: event.answer,
        surface: {
          ...base,
          ...(state.listen === "listening" ? { includeScreen: state.listenIncludeScreen } : {}),
          thinking: false,
          answer: event.answer,
          streaming: false
        }
      };
    }
    case "clear-answer":
      if (state.surface.kind !== "main") return state;
      return {
        ...state,
        turns: [],
        ardenUnread: false,
        activeTab: state.listen === "listening" ? "transcript" : state.activeTab,
        surface: {
          ...state.surface,
          thinking: false,
          answer: undefined,
          streaming: false
        }
      };
    case "listen-started": {
      const base = currentMain(state.surface);
      return {
        ...state,
        listen: "listening",
        mode: event.mode,
        muted: false,
        listenIncludeScreen: false,
        activeTab: "transcript",
        wellOpen: true,
        errorId: undefined,
        surface: {
          ...base,
          includeScreen: false,
          screenTouched: false
        }
      };
    }
    case "listen-resumed": {
      const base = currentMain(state.surface);
      return {
        ...state,
        listen: "listening",
        mode: event.mode,
        muted: false,
        wellOpen: true,
        errorId: undefined,
        surface: {
          ...base,
          includeScreen: state.listenIncludeScreen
        }
      };
    }
    case "listen-stopped":
      return {
        ...state,
        listen: "stopped",
        muted: false,
        turns: settleTurns(state.turns),
        surface: { kind: "stopped", lines: event.lines, durationSec: event.durationSec }
      };
    case "listen-finished":
      return {
        ...state,
        listen: "off",
        muted: false,
        listenIncludeScreen: false,
        transcript: [],
        turns: [],
        activeTab: "transcript",
        wellOpen: false,
        ardenUnread: false,
        lastAnswer: undefined,
        errorId: undefined,
        surface: NONE
      };
    case "error":
      return {
        ...state,
        turns: settleTurns(state.turns),
        errorId: event.id,
        surface: { kind: "error", id: event.id, message: event.message }
      };
    case "reopen-last":
      if (state.lastAnswer === undefined) return state;
      return {
        ...state,
        surface: {
          ...currentMain(state.surface),
          thinking: false,
          answer: state.lastAnswer,
          streaming: false
        }
      };
    case "anchor":
      return state.edge === event.edge ? state : { ...state, edge: event.edge };
    case "sized":
      return state.manualSize === event.manual ? state : { ...state, manualSize: event.manual };
    case "toggle-close":
    case "dismiss":
      if (state.listen === "listening") {
        return {
          ...state,
          activeTab: "transcript",
          surface: currentMain(state.surface)
        };
      }
      return {
        ...state,
        surface: NONE
      };
  }
}

function parseScreen(value: unknown): AsideScreenAttachment | undefined {
  if (!isRecord(value)) return undefined;
  const rawImg = value["image"];
  const rawMedia = isRecord(rawImg) ? rawImg["media_type"] : undefined;
  const mediaType: "image/jpeg" | "image/png" | undefined =
    rawMedia === "image/jpeg" || rawMedia === "image/png" ? rawMedia : undefined;
  const image: AsideScreenAttachment["image"] =
    isRecord(rawImg) && mediaType !== undefined && typeof rawImg["data"] === "string"
      ? { media_type: mediaType, data: rawImg["data"] }
      : undefined;
  const app_name = typeof value["app_name"] === "string" ? value["app_name"] : undefined;
  const window_title =
    typeof value["window_title"] === "string" ? value["window_title"] : undefined;
  if (image === undefined && app_name === undefined && window_title === undefined) return undefined;
  return {
    ...(image === undefined ? {} : { image }),
    ...(app_name === undefined ? {} : { app_name }),
    ...(window_title === undefined ? {} : { window_title })
  };
}

function parseTranscriptLines(value: unknown): readonly AsideTranscriptLine[] {
  if (!Array.isArray(value)) return [];
  const rows: AsideTranscriptLine[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const seq = item["seq"];
    const atMs = item["at_ms"];
    const channel = item["channel"];
    const text = item["text"];
    if (
      typeof seq !== "number" ||
      typeof atMs !== "number" ||
      (channel !== "me" && channel !== "them") ||
      typeof text !== "string"
    ) {
      continue;
    }
    rows.push({
      seq,
      atMs,
      channel,
      text,
      partial: item["partial"] === true
    });
  }
  return rows;
}

export function parseAsideAnswer(value: unknown): AsideAnswerData | undefined {
  if (!isRecord(value) || typeof value["answer"] !== "string") return undefined;
  const used = Array.isArray(value["used"])
    ? value["used"].filter((item): item is string => typeof item === "string")
    : [];
  const jobs = Array.isArray(value["jobs"])
    ? value["jobs"].filter((item): item is string => typeof item === "string")
    : [];
  const rawSession = value["session"];
  const sessionId =
    isRecord(rawSession) &&
    rawSession["kind"] === "session" &&
    typeof rawSession["session_id"] === "string"
      ? rawSession["session_id"]
      : undefined;
  return {
    text: value["answer"],
    sessionId,
    used,
    jobs,
    handedOff: value["handed_off"] === true
  };
}

export function parseAsideHostEvent(
  value: unknown,
  makeId: () => string
): AsidePanelEvent | undefined {
  if (!isRecord(value) || typeof value["kind"] !== "string") return undefined;
  switch (value["kind"]) {
    case "tap": {
      const rawListen = value["listenState"];
      const listen =
        rawListen === "off" || rawListen === "listening" || rawListen === "stopped"
          ? rawListen
          : undefined;
      const rawMode = value["mode"];
      const mode = rawMode === "mic" || rawMode === "both" ? rawMode : undefined;
      const screenAvailable = value["screenAvailable"] === true ? true : undefined;
      return {
        type: "tap",
        screen: parseScreen(value["screen"]),
        ...(screenAvailable === undefined ? {} : { screenAvailable }),
        ...(listen === undefined ? {} : { listen }),
        ...(mode === undefined ? {} : { mode })
      };
    }
    case "screen-ready":
      return { type: "screen-ready", screen: parseScreen(value["screen"]) };
    case "muted":
      return typeof value["muted"] === "boolean"
        ? { type: "muted", muted: value["muted"] }
        : undefined;
    case "transcript":
      return { type: "transcript", lines: parseTranscriptLines(value["lines"]) };
    case "hold-start":
      return { type: "hold-start" };
    case "hold-transcript":
      return typeof value["text"] === "string"
        ? { type: "hold-transcript", text: value["text"] }
        : undefined;
    case "hold-cancelled":
      return { type: "hold-cancelled" };
    case "thinking":
      return typeof value["prompt"] === "string"
        ? { type: "thinking", prompt: value["prompt"] }
        : { type: "thinking" };
    case "answer-delta":
      return typeof value["delta"] === "string"
        ? { type: "answer-delta", delta: value["delta"] }
        : undefined;
    case "answer": {
      const answer = parseAsideAnswer(value["result"]);
      return answer === undefined ? undefined : { type: "answer", answer };
    }
    case "listen-started": {
      const mode = value["mode"] === "both" ? "both" : "mic";
      return { type: "listen-started", mode };
    }
    case "listen-resumed": {
      const mode = value["mode"] === "both" ? "both" : "mic";
      return { type: "listen-resumed", mode };
    }
    case "listen-stopped": {
      const stop = isRecord(value["stop"]) ? value["stop"] : undefined;
      const lines = typeof stop?.["lines"] === "number" ? stop["lines"] : 0;
      const durationSec = typeof stop?.["duration_sec"] === "number" ? stop["duration_sec"] : 0;
      return { type: "listen-stopped", lines, durationSec };
    }
    case "listen-finished":
      return { type: "listen-finished" };
    case "anchor": {
      const edge = value["edge"] === "top" ? "top" : "bottom";
      return { type: "anchor", edge };
    }
    case "sized":
      return { type: "sized", manual: value["manual"] === true };
    case "toggle-close":
      return { type: "toggle-close" };
    case "cancel":
      return { type: "dismiss" };
    case "error": {
      const message =
        typeof value["message"] === "string" && value["message"].trim() !== ""
          ? value["message"].trim()
          : "Aside ran into a problem.";
      return { type: "error", id: makeId(), message };
    }
    default:
      return undefined;
  }
}
