import Mic01Icon from "@hugeicons/core-free-icons/Mic01Icon";
import MicOff01Icon from "@hugeicons/core-free-icons/MicOff01Icon";
import { isRecord } from "@arden-hq/std/json";
import { motion } from "motion/react";
import { useCallback, useReducer, useRef, useState, type ReactElement } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Icon,
  Monitor,
  Play,
  Stop,
  X
} from "@/components/icons";
import {
  AsideBar,
  AsideBody,
  AsideErrorRow,
  AsideInputRow,
  AsideInset,
  AsideJobLine,
  AsideLead,
  AsideMeta,
  AsideRow,
  AsideSpeakerMark,
  AsideSpoken,
  AsideStage,
  AsideSwitchRow,
  AsideTabMark,
  AsideThread,
  AsideTranscript,
  AsideWave,
  AsideWell,
  type AsideAudioLevels,
  type AsideSpeaker,
  type AsideTranscriptItem,
  type AsideTurnItem,
  type AsideVadReading,
  type AsideVadState
} from "@/components/layout/AsideParts";
import {
  asideCapsuleResizeTargets,
  measureAsideCapsuleHeight
} from "@/components/layout/asideMeasure";
import { MotionPolicy } from "@/components/MotionPolicy";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { PopPresence } from "@/components/ui/PopPresence";
import { StatusMark } from "@/components/ui/StatusMark";
import { createTabs } from "@/components/ui/Tabs";
import { Toolbar } from "@/components/ui/Toolbar";
import {
  ASIDE_ANSWER_MS,
  ASIDE_PANEL_START,
  asidePanelReducer,
  parseAsideAnswer,
  parseAsideHostEvent,
  type AsidePanelState,
  type AsideTab
} from "@/features/aside";
import { useReduceMotionPref } from "@/hooks/useReduceMotion";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { asideBridge } from "@/lib/desktop/bridge";
import { haptic } from "@/lib/desktop/haptics";
import { isImeKey } from "@/lib/dom/keyboard";
import { focusHolds } from "@/lib/dom/panelFocus";
import {
  BLUR,
  DISTANCE,
  EASE_OUT,
  EXIT_FAST,
  MOTION,
  SHEET_ENTER_TRANSITION
} from "@/lib/motion/tokens";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useFrameRetry } from "@/lib/react/useFrames";
import { useLatest } from "@/lib/react/useLatest";
import { useSubscription } from "@/lib/react/useSubscription";
import { useTimeout } from "@/lib/react/useTimeout";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { ASIDE_CHORD_LABEL } from "@/stores/pref-types";
import { loadPrefs } from "@/stores/prefs";

type AsideSurface = AsidePanelState["surface"];
type AsideShownSurface = Exclude<AsideSurface, { readonly kind: "none" }>;

const FOCUS_RETRY_FRAMES = 45;
const COPIED_MS = 1_400;
const IDLE_VAD: AsideVadReading = { active: false, prob: 0 };
const SILENT_LEVELS: AsideAudioLevels = { me: 0, them: 0 };
const IDLE_VADS: AsideListenVads = { me: IDLE_VAD, them: IDLE_VAD, hold: IDLE_VAD };

interface AsideListenVads extends AsideVadState {
  readonly hold: AsideVadReading;
}

const { Tabs: SwitchTabs, Tab: SwitchTab } = createTabs<AsideTab>();

const VIEW_ENTER = { opacity: 0, y: DISTANCE.traceRow } as const;
const VIEW_SETTLED = { opacity: 1, y: 0 } as const;
const VIEW_TRANSITION = { duration: MOTION.snap, ease: EASE_OUT } as const;

const SWAP_TRANSITION = { duration: MOTION.base, ease: EASE_OUT } as const;
const SWAP_SETTLED = {
  opacity: 1,
  y: 0,
  filter: "blur(0px)",
  transitionEnd: { filter: "none" }
} as const;
const SWAP_EXIT = {
  opacity: 0,
  filter: `blur(${BLUR.subtle}px)`,
  transition: { duration: MOTION.snap, ease: EASE_OUT }
} as const;

function asideFit(compact: boolean, collapsed: boolean): "compact" | "collapsed" | "open" {
  if (compact) return "compact";
  return collapsed ? "collapsed" : "open";
}

function formatJobLabel(jobs: readonly string[]): string | undefined {
  const first = jobs[0];
  if (first === undefined) return undefined;
  if (jobs.length > 1) return `${first} (+${jobs.length - 1})`;
  return `${first}…`;
}

function speakerOf(vads: AsideListenVads): AsideSpeaker {
  if (vads.me.active || vads.hold.active) return "me";
  if (vads.them.active) return "them";
  return "none";
}

function readNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key];
  return typeof value === "number" ? value : undefined;
}

function withVad(
  vads: AsideListenVads,
  raw: Record<string, unknown>,
  reading: AsideVadReading
): AsideListenVads {
  const channel = raw["channel"];
  if (channel === "them") return { ...vads, them: reading };
  if (channel === "hold") return { ...vads, hold: reading };
  return { ...vads, me: reading };
}

function transcriptKey(lines: readonly AsideTranscriptItem[]): string {
  const tail = lines[lines.length - 1];
  return `${lines.length}:${tail?.seq ?? 0}:${tail?.text.length ?? 0}`;
}

function threadKey(turns: readonly AsideTurnItem[]): string {
  const tail = turns[turns.length - 1];
  return `${turns.length}:${tail?.id ?? ""}:${tail?.text.length ?? 0}:${tail?.streaming === true}`;
}

function swapKey(surface: AsideShownSurface): string {
  return surface.kind === "error" ? `error-${surface.id}` : surface.kind;
}

export function AsideCapsule(): ReactElement {
  useReduceMotionPref();
  useThemeEffect();

  const [state, dispatch] = useReducer(asidePanelReducer, ASIDE_PANEL_START);
  const [held, setHeld] = useState<AsideShownSurface | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [speaker, setSpeaker] = useState<AsideSpeaker>("none");
  const [focusTicket, setFocusTicket] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const capsuleRef = useRef<HTMLElement>(null);
  const levelsRef = useRef<AsideAudioLevels>(SILENT_LEVELS);
  const vadsRef = useRef<AsideListenVads>(IDLE_VADS);
  const chord = useStore((store) => store.prefs.asideChord);
  const draftRef = useLatest(draft);
  const surfaceRef = useLatest<AsideSurface>(state.surface);
  const listenRef = useLatest(state.listen);

  const readLevels = useCallback(() => levelsRef.current, []);
  const readVads = useCallback(() => vadsRef.current, []);
  const readHoldVads = useCallback(
    (): AsideVadState => ({ me: vadsRef.current.hold, them: IDLE_VAD }),
    []
  );
  const quietAudio = useCallback(() => {
    levelsRef.current = SILENT_LEVELS;
    vadsRef.current = IDLE_VADS;
    setSpeaker("none");
  }, []);

  const { surface } = state;
  if (surface.kind !== "none" && surface !== held) setHeld(surface);
  const view = surface.kind === "none" ? held : surface;
  const open = surface.kind !== "none" && !closing;

  const finishClose = useCallback(() => {
    quietAudio();
    setHeld(undefined);
    setClosing(false);
    dispatch({ type: "dismiss" });
    setDraft("");
    setHovered(false);
    setInputFocused(false);
    setCopied(false);
    void asideBridge()?.close();
  }, [quietAudio]);

  const dismiss = useCallback(() => {
    if (listenRef.current === "listening") {
      setDraft("");
      setHovered(false);
      setInputFocused(false);
      setCopied(false);
      inputRef.current?.blur();
      dispatch({ type: "dismiss" });
      return;
    }
    setClosing(true);
  }, [listenRef]);

  useSubscription(() => {
    const ab = asideBridge();
    if (ab === undefined) return undefined;
    return ab.onEvent((raw) => {
      if (isRecord(raw) && raw["kind"] === "level") {
        const rms = readNumber(raw, "rms") ?? 0;
        levelsRef.current = {
          me: readNumber(raw, "me") ?? rms,
          them: readNumber(raw, "them") ?? 0
        };
        return;
      }
      if (isRecord(raw) && raw["kind"] === "vad" && typeof raw["active"] === "boolean") {
        const next = withVad(vadsRef.current, raw, {
          active: raw["active"],
          prob: readNumber(raw, "prob") ?? 0
        });
        vadsRef.current = next;
        setSpeaker(speakerOf(next));
        return;
      }
      if (isRecord(raw) && raw["kind"] === "blur") {
        const cur = surfaceRef.current;
        if (
          listenRef.current === "off" &&
          cur.kind === "main" &&
          cur.answer === undefined &&
          !cur.thinking &&
          draftRef.current.trim() === ""
        ) {
          dismiss();
        }
        return;
      }
      const event = parseAsideHostEvent(raw, () => crypto.randomUUID());
      if (event === undefined) return;
      if (event.type === "dismiss" || event.type === "toggle-close") {
        quietAudio();
        dismiss();
        return;
      }
      setClosing(false);
      if (
        event.type === "hold-start" ||
        event.type === "listen-started" ||
        event.type === "listen-stopped" ||
        (event.type === "muted" && event.muted)
      ) {
        quietAudio();
      }
      if (event.type === "tap") {
        useStore.setState({ prefs: loadPrefs() });
        setDraft("");
        setHovered(false);
        setCopied(false);
        setFocusTicket((n) => n + 1);
      }
      if (event.type === "answer") {
        setFocusTicket((n) => n + 1);
      }
      dispatch(event);
    });
  }, [dismiss, draftRef, listenRef, quietAudio, surfaceRef]);

  const isCompact =
    view?.kind === "main" &&
    state.listen !== "listening" &&
    state.turns.length === 0 &&
    !view.thinking;
  const isCollapsed = view?.kind === "main" && state.listen === "listening" && !state.wellOpen;
  const fit = asideFit(isCompact, isCollapsed);

  const syncSize = useCallback(() => {
    const el = capsuleRef.current;
    if (el === null) return;
    void asideBridge()?.resize({ height: measureAsideCapsuleHeight(el), fit });
  }, [fit]);

  useResizeObserver(
    () => asideCapsuleResizeTargets(capsuleRef.current),
    syncSize,
    [
      view !== undefined,
      view?.kind,
      fit,
      state.listen,
      state.activeTab,
      state.wellOpen,
      state.turns.length > 0
    ],
    { beforePaint: true, immediate: true }
  );
  useEventListener(window, "resize", syncSize, { enabled: view !== undefined });

  useFrameRetry(
    () => inputRef.current !== null && focusHolds(inputRef.current, (el) => el.focus()),
    open && surface.kind === "main" && focusTicket > 0 ? FOCUS_RETRY_FRAMES : null,
    [surface.kind, focusTicket]
  );

  useFrameRetry(
    () => capsuleRef.current !== null && focusHolds(capsuleRef.current, (el) => el.focus()),
    open && (surface.kind === "stopped" || surface.kind === "error") ? FOCUS_RETRY_FRAMES : null,
    [surface.kind]
  );

  const hasSettledAnswer =
    surface.kind === "main" && surface.answer !== undefined && !surface.streaming;
  const answerAutoHidePaused = hovered || inputFocused || draft !== "";

  useTimeout(
    () => dismiss(),
    hasSettledAnswer && state.listen === "off" && !answerAutoHidePaused && open
      ? ASIDE_ANSWER_MS
      : null,
    { restartOn: [surface, state.listen, answerAutoHidePaused, open] }
  );

  useTimeout(() => setCopied(false), copied ? COPIED_MS : null, { restartOn: [copied] });

  const handleAsk = async (prompt: string, handoff = false) => {
    const ab = asideBridge();
    if (ab === undefined || busy) return;
    const screen = surface.kind === "main" ? surface.screen : undefined;
    const includeScreen = surface.kind === "main" && surface.includeScreen;
    const captureLiveScreen =
      includeScreen && (state.listen === "listening" || screen?.image === undefined);
    let screenPayload: {
      readonly capture_screen?: boolean;
      readonly image?: { readonly media_type: "image/jpeg" | "image/png"; readonly data: string };
    } = {};
    if (captureLiveScreen) {
      screenPayload = { capture_screen: true };
    } else if (includeScreen && screen?.image !== undefined) {
      screenPayload = { image: screen.image };
    }
    setBusy(true);
    setCopied(false);
    dispatch({ type: "thinking", prompt });
    const raw = await ab
      .ask({
        ...(prompt === "" ? {} : { prompt }),
        ...screenPayload,
        ...(screen?.app_name === undefined ? {} : { app_name: screen.app_name }),
        ...(screen?.window_title === undefined ? {} : { window_title: screen.window_title }),
        ...(handoff ? { handoff: true } : {})
      })
      .catch(() => undefined);
    setBusy(false);
    if (isRecord(raw) && raw["ok"] === true) {
      const answer = parseAsideAnswer(raw["data"]);
      if (answer !== undefined) {
        setDraft("");
        if (answer.handedOff) {
          finishClose();
          return;
        }
        dispatch({ type: "answer", answer });
        setFocusTicket((n) => n + 1);
        return;
      }
    }
    const errData = isRecord(raw) ? raw["data"] : undefined;
    const rawError = isRecord(raw) && typeof raw["error"] === "string" ? raw["error"] : undefined;
    const errDetail =
      isRecord(errData) && typeof errData["detail"] === "string" ? errData["detail"] : undefined;
    dispatch({
      type: "error",
      id: crypto.randomUUID(),
      message: rawError ?? errDetail ?? "Could not get an answer."
    });
  };

  const handleHandoff = async (prompt: string) => {
    const ab = asideBridge();
    if (ab === undefined || busy) return;
    setBusy(true);
    dispatch({ type: "thinking" });
    const raw = await ab.handoff(prompt).catch(() => undefined);
    setBusy(false);
    if (isRecord(raw) && raw["ok"] === true) {
      setDraft("");
      finishClose();
      return;
    }
    const rawError = isRecord(raw) && typeof raw["error"] === "string" ? raw["error"] : undefined;
    dispatch({
      type: "error",
      id: crypto.randomUUID(),
      message: rawError ?? "Could not continue in Main."
    });
  };

  const handleReset = async () => {
    const ab = asideBridge();
    if (ab === undefined || busy) return;
    setBusy(true);
    await ab.reset().catch(() => undefined);
    setBusy(false);
    setDraft("");
    dispatch({ type: "clear-answer" });
  };

  const handleToggleMute = async () => {
    const ab = asideBridge();
    if (ab === undefined) return;
    const next = !state.muted;
    dispatch({ type: "muted", muted: next });
    await ab.setMuted(next).catch(() => undefined);
  };

  const handleStopListen = async () => {
    const ab = asideBridge();
    if (ab === undefined || stopping) return;
    setStopping(true);
    await ab.stop().catch(() => undefined);
    setStopping(false);
  };

  const handleFinishListen = async (action: "save" | "resume" | "discard") => {
    const ab = asideBridge();
    if (ab === undefined || busy) return;
    setBusy(true);
    await ab.finish(action).catch(() => undefined);
    setBusy(false);
    if (action !== "resume") finishClose();
  };

  const edgeSign = state.edge === "top" ? -1 : 1;
  const enterPose = {
    opacity: 0,
    y: edgeSign * DISTANCE.contentSwap,
    scale: 0.98,
    filter: `blur(${BLUR.entry}px)`
  };
  const visiblePose = {
    opacity: 1,
    y: 0,
    scale: 1,
    filter: "blur(0px)",
    transitionEnd: { filter: "none" }
  };
  const exitPose = {
    opacity: 0,
    y: edgeSign * DISTANCE.entry,
    scale: 0.985,
    filter: `blur(${BLUR.subtle}px)`
  };
  const swapEnter = {
    opacity: 0,
    y: edgeSign * DISTANCE.traceRow,
    filter: `blur(${BLUR.subtle}px)`
  };

  const renderMain = (shown: Extract<AsideShownSurface, { readonly kind: "main" }>) => {
    const listening = state.listen === "listening";
    const hasAnswer = shown.answer !== undefined;
    const latest = state.turns[state.turns.length - 1];
    const jobLabel = latest === undefined ? undefined : formatJobLabel(latest.jobs);
    const hasImage = shown.screen?.image !== undefined;
    const screenLabel = shown.screen?.app_name?.trim() || "Screen";
    const typed = draft.trim() !== "";
    const canSubmit = typed || listening || shown.includeScreen;
    const compact = !listening && state.turns.length === 0 && !shown.thinking;
    const submit = (handoff: boolean) => {
      if (!canSubmit || busy || shown.streaming) return;
      if (handoff && hasAnswer) {
        void handleHandoff(draft.trim());
      } else {
        void handleAsk(draft.trim(), handoff);
      }
    };
    const sendLabel = typed || !listening ? "Send" : "Help";
    const screenTip = shown.includeScreen ? `Screen: ${screenLabel}` : "Include screen";
    let placeholder = "Ask Arden…";
    if (shown.streaming || shown.thinking) placeholder = "Thinking…";
    else if (state.turns.length > 0) placeholder = "Follow up…";
    else if (listening) placeholder = "Ask or press ↩ for help…";

    let statusLabel = "Listening";
    if (state.muted) statusLabel = "Muted";
    else if (speaker === "me") statusLabel = "You are speaking";
    else if (speaker === "them") statusLabel = "They are speaking";

    const tools = (
      <>
        <Button
          variant="ghost"
          size="2xs"
          iconOnly
          aria-label="Copy answer"
          tooltip="Copy"
          onClick={() => {
            void navigator.clipboard?.writeText(latest?.text ?? "");
            setCopied(true);
          }}
        >
          {copied ? <Check size={ICON.XS} /> : <Copy size={ICON.XS} />}
        </Button>
        <Button
          variant="ghost"
          size="2xs"
          iconOnly
          aria-label="Continue in Main"
          tooltip="Continue in Main"
          shortcut="⌘↩"
          onClick={() => void handleHandoff(draft.trim())}
        >
          <ArrowUpRight size={ICON.XS} />
        </Button>
        <Button
          variant="ghost"
          size="2xs"
          iconOnly
          aria-label="Clear answer"
          tooltip="Clear"
          shortcut="⌘R"
          disabled={busy}
          onClick={() => void handleReset()}
        >
          <X size={ICON.XS} />
        </Button>
      </>
    );

    const job =
      jobLabel === undefined ? undefined : (
        <AsideJobLine
          mark={<StatusMark kind="dot" tone="accent" label="Working" />}
          label={jobLabel}
        />
      );

    const ardenActive = state.ardenUnread || latest?.streaming === true;

    return (
      <AsideBody compact={compact}>
        {listening && (
          <AsideBar
            left={
              <AsideLead>
                <AsideSpeakerMark speaker={state.muted ? "none" : speaker} label={statusLabel} />
                <span>{state.muted ? "Muted" : "Listening"}</span>
              </AsideLead>
            }
            center={
              <AsideWave
                readLevels={readLevels}
                readVads={readVads}
                muted={state.muted}
                busy={shown.thinking}
              />
            }
            right={
              <Toolbar label="Listening controls" gap="xs">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  tone={state.muted ? "danger" : undefined}
                  active={state.muted}
                  aria-label={state.muted ? "Unmute" : "Mute"}
                  tooltip={state.muted ? "Unmute" : "Mute"}
                  onClick={() => void handleToggleMute()}
                >
                  <Icon icon={state.muted ? MicOff01Icon : Mic01Icon} size={ICON.SM} />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label="Stop listening"
                  tooltip="Stop listening"
                  disabled={stopping}
                  onClick={() => {
                    haptic("levelChange");
                    void handleStopListen();
                  }}
                >
                  <Stop size={ICON.SM} />
                </Button>
              </Toolbar>
            }
          />
        )}

        <AsideInset>
          {listening && (
            <AsideSwitchRow
              start={
                <SwitchTabs
                  value={state.activeTab}
                  onChange={(tab) => dispatch({ type: "select-tab", tab })}
                  variant="segmented"
                  size="sm"
                  label="Aside view"
                >
                  <SwitchTab value="transcript" aria-label="Transcript">
                    Transcript
                    {state.activeTab === "arden" && !state.muted && (
                      <AsideTabMark tone={speaker === "me" ? "me" : "them"} />
                    )}
                  </SwitchTab>
                  <SwitchTab value="arden" aria-label="Arden">
                    Arden
                    {state.activeTab === "transcript" && ardenActive && <AsideTabMark tone="me" />}
                  </SwitchTab>
                </SwitchTabs>
              }
              end={
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  aria-label={state.wellOpen ? "Collapse" : "Expand"}
                  tooltip={state.wellOpen ? "Collapse" : "Expand"}
                  onClick={() => dispatch({ type: "toggle-well" })}
                >
                  {state.wellOpen ? <ChevronUp size={ICON.SM} /> : <ChevronDown size={ICON.SM} />}
                </Button>
              }
            />
          )}

          {listening && state.wellOpen && (
            <AsideWell
              key={state.activeTab}
              contentKey={
                state.activeTab === "transcript"
                  ? transcriptKey(state.transcript)
                  : threadKey(state.turns)
              }
            >
              <motion.div
                className="aside-capsule__view"
                initial={VIEW_ENTER}
                animate={VIEW_SETTLED}
                transition={VIEW_TRANSITION}
              >
                {state.activeTab === "transcript" ? (
                  <AsideTranscript lines={state.transcript} />
                ) : (
                  <AsideThread
                    turns={state.turns}
                    tools={tools}
                    job={job}
                    empty="Ask anything about the conversation."
                  />
                )}
              </motion.div>
            </AsideWell>
          )}

          {!listening && !compact && (
            <AsideWell contentKey={threadKey(state.turns)}>
              <AsideThread turns={state.turns} tools={tools} job={job} />
            </AsideWell>
          )}

          <AsideInputRow
            ref={inputRef}
            nested={!compact}
            label="Ask Arden"
            placeholder={placeholder}
            value={draft}
            disabled={busy || shown.streaming}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onKeyDown={(event) => {
              if (isImeKey(event)) return;
              if (event.key === "Enter" && event.metaKey) {
                event.preventDefault();
                submit(true);
              } else if (event.key === "Enter") {
                event.preventDefault();
                submit(false);
              } else if (
                (event.key === "s" || event.key === "S") &&
                event.metaKey &&
                event.shiftKey &&
                (hasImage || listening)
              ) {
                event.preventDefault();
                dispatch({ type: "toggle-screen" });
              } else if ((event.key === "r" || event.key === "R") && event.metaKey) {
                event.preventDefault();
                void handleReset();
              } else if (event.key === "Escape") {
                event.preventDefault();
                dismiss();
              }
            }}
            end={
              <Toolbar label="Ask actions" gap="xs">
                {(hasImage || listening) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    active={shown.includeScreen}
                    tone={shown.includeScreen ? "accent" : undefined}
                    aria-label={screenTip}
                    tooltip={screenTip}
                    shortcut="⇧⌘S"
                    disabled={busy || shown.streaming}
                    onClick={() => dispatch({ type: "toggle-screen" })}
                  >
                    <Monitor size={ICON.SM} />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label="Continue in Main"
                  tooltip="Continue in Main"
                  shortcut="⌘↩"
                  disabled={busy || shown.streaming || (!canSubmit && !hasAnswer)}
                  onClick={() => submit(true)}
                >
                  <ArrowUpRight size={ICON.SM} />
                </Button>
                <Button
                  size="sm"
                  iconOnly
                  iconTone="primary"
                  shape="circle"
                  aria-label={sendLabel}
                  tooltip={sendLabel}
                  shortcut="↩"
                  disabled={busy || shown.streaming || !canSubmit}
                  onClick={() => {
                    haptic("generic");
                    submit(false);
                  }}
                >
                  <ArrowUp size={ICON.SM} />
                </Button>
              </Toolbar>
            }
          />
        </AsideInset>
      </AsideBody>
    );
  };

  const renderContent = (shown: AsideShownSurface) => {
    switch (shown.kind) {
      case "main":
        return renderMain(shown);

      case "hold":
        return (
          <AsideBody>
            <AsideInset>
              {shown.spoken !== "" && <AsideSpoken text={shown.spoken} />}
              <AsideRow
                left={<AsideSpeakerMark speaker={speaker} label="Listening" />}
                center={<AsideWave readLevels={readLevels} readVads={readHoldVads} />}
                right={
                  <AsideMeta>
                    Release
                    <Kbd keys={ASIDE_CHORD_LABEL[chord]} variant="text" />
                  </AsideMeta>
                }
              />
            </AsideInset>
          </AsideBody>
        );

      case "error":
        return (
          <AsideBody>
            <AsideInset>
              <AsideErrorRow
                mark={<StatusMark kind="dot" tone="bad" label="Error" />}
                message={shown.message}
                action={
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    aria-label="Dismiss"
                    tooltip="Dismiss"
                    shortcut="Esc"
                    onClick={dismiss}
                  >
                    <X size={ICON.SM} />
                  </Button>
                }
              />
            </AsideInset>
          </AsideBody>
        );

      case "stopped": {
        const detail = shown.lines > 0 ? `${shown.lines} lines` : `${shown.durationSec}s`;
        return (
          <AsideBody>
            <AsideInset>
              <AsideRow
                left={
                  <>
                    <AsideLead>Listening paused</AsideLead>
                    <AsideMeta>{detail}</AsideMeta>
                  </>
                }
                right={
                  <Toolbar label="Session actions" gap="xs">
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label="Resume"
                      tooltip="Resume"
                      shortcut="R"
                      disabled={busy}
                      onClick={() => void handleFinishListen("resume")}
                    >
                      <Play size={ICON.SM} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label="Discard"
                      tooltip="Discard"
                      shortcut="Esc"
                      disabled={busy}
                      onClick={() => void handleFinishListen("discard")}
                    >
                      <X size={ICON.SM} />
                    </Button>
                    <Button
                      size="xs"
                      iconOnly
                      iconTone="primary"
                      shape="circle"
                      aria-label="Save to Main"
                      tooltip="Save to Main"
                      shortcut="↩"
                      disabled={busy}
                      onClick={() => {
                        haptic("generic");
                        void handleFinishListen("save");
                      }}
                    >
                      <Check size={ICON.SM} />
                    </Button>
                  </Toolbar>
                }
              />
            </AsideInset>
          </AsideBody>
        );
      }
    }
  };

  return (
    <MotionPolicy>
      <AsideStage edge={state.edge} manualSize={state.manualSize}>
        {view !== undefined && (
          <motion.section
            ref={capsuleRef}
            tabIndex={view.kind === "stopped" || view.kind === "error" ? -1 : undefined}
            className="aside-capsule"
            data-compact={isCompact ? "" : undefined}
            data-collapsed={isCollapsed ? "" : undefined}
            data-listening={state.listen === "listening" ? "" : undefined}
            initial={enterPose}
            animate={open ? visiblePose : exitPose}
            transition={open ? SHEET_ENTER_TRANSITION : EXIT_FAST}
            onAnimationComplete={() => {
              if (!open) finishClose();
            }}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onKeyDown={(event) => {
              if (view.kind === "stopped") {
                if (
                  event.key === "Enter" &&
                  !(event.target instanceof HTMLElement && event.target.closest("button") !== null)
                ) {
                  event.preventDefault();
                  void handleFinishListen("save");
                } else if (event.key === "r" || event.key === "R") {
                  event.preventDefault();
                  void handleFinishListen("resume");
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  void handleFinishListen("discard");
                }
              } else if (view.kind === "error" && event.key === "Escape") {
                event.preventDefault();
                dismiss();
              }
            }}
          >
            <div className="aside-capsule__frame">
              <PopPresence>
                <motion.div
                  key={swapKey(view)}
                  className="aside-capsule__swap"
                  initial={swapEnter}
                  animate={SWAP_SETTLED}
                  exit={SWAP_EXIT}
                  transition={SWAP_TRANSITION}
                >
                  {renderContent(view)}
                </motion.div>
              </PopPresence>
            </div>
          </motion.section>
        )}
      </AsideStage>
    </MotionPolicy>
  );
}
