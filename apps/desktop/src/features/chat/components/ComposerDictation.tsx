import { useState } from "react";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import Mic01Icon from "@hugeicons/core-free-icons/Mic01Icon";
import { Check, Icon, RotateCcw, X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { BLUR, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import type { Dictation } from "@/features/chat/hooks/useDictation";
import {
  type DictationState,
  DICTATION_BLOCK,
  DICTATION_STATE_KIND
} from "@/features/chat/lib/dictation";
import { RecordingLine } from "@/features/chat/components/RecordingLine";
import "@/features/chat/components/dictation.css";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";

function micTitle(state: DictationState): string {
  switch (state.kind) {
    case DICTATION_STATE_KIND.blocked:
      switch (state.reason) {
        case DICTATION_BLOCK.denied:
          return "macOS blocks the microphone. Turn it on in Settings → Permissions.";
        case DICTATION_BLOCK.unavailable:
          return "Arden could not open the microphone. Press to try again.";
        case DICTATION_BLOCK.speechDenied:
          return "macOS blocks speech recognition. Turn it on in System Settings → Privacy & Security.";
        case DICTATION_BLOCK.noSpeechModel:
          return "This Mac has no speech model for your language.";
      }
    case DICTATION_STATE_KIND.failed:
      return "Could not turn the recording into text. Press to try again, or press Esc to drop it.";
    case DICTATION_STATE_KIND.idle:
    case DICTATION_STATE_KIND.starting:
    case DICTATION_STATE_KIND.recording:
    case DICTATION_STATE_KIND.transcribing:
      return "Dictate";
  }
}

export function ComposerDictation({ dictation }: { dictation: Dictation }): React.JSX.Element {
  const { state } = dictation;
  const reduced = useReducedMotionConfig() === true;
  const transcriptionLabel = dictation.preparing ? "Getting speech ready" : "Transcribing";
  const active =
    state.kind === DICTATION_STATE_KIND.recording ||
    state.kind === DICTATION_STATE_KIND.transcribing;
  const micHasShortcut = ["idle", "starting", "recording", "transcribing"].includes(state.kind);
  const told =
    (state.kind === DICTATION_STATE_KIND.failed || state.kind === DICTATION_STATE_KIND.blocked) &&
    state.told;
  return (
    <>
      <Button
        iconOnly
        shape="circle"
        className={clsx(
          "composer-tool-button composer-toolbar-control",
          state.kind === DICTATION_STATE_KIND.blocked &&
            (state.reason === DICTATION_BLOCK.denied ||
              state.reason === DICTATION_BLOCK.speechDenied) &&
            "opacity-[var(--opacity-disabled)]"
        )}
        aria-label={
          state.kind === DICTATION_STATE_KIND.failed ? "Try the recording again" : "Dictate"
        }
        aria-busy={state.kind === DICTATION_STATE_KIND.starting || undefined}
        title={micTitle(state)}
        shortcut={micHasShortcut ? shortcutCaps("dictate") : undefined}
        tooltipOpen={told}
        onClick={dictation.press}
      >
        {state.kind === DICTATION_STATE_KIND.failed ? (
          <RotateCcw size={ICON.LG} />
        ) : (
          <Icon icon={Mic01Icon} size={ICON.LG} />
        )}
      </Button>
      <AnimatePresence initial={false}>
        {active && (
          <motion.div
            key="recording"
            role="status"
            aria-label={
              state.kind === DICTATION_STATE_KIND.transcribing ? transcriptionLabel : "Recording"
            }
            className="composer-dictation"
            initial={reduced ? { opacity: 0 } : { opacity: 0, filter: `blur(${BLUR.dissolve}px)` }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, filter: `blur(${BLUR.dissolve}px)` }}
            transition={{
              duration: reduced ? MOTION.reduced : MOTION.base,
              ease: EASE_OUT
            }}
          >
            <Recording
              dictation={dictation}
              busy={state.kind === DICTATION_STATE_KIND.transcribing}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function Recording({ dictation, busy }: { dictation: Dictation; busy: boolean }) {
  const seconds = useSeconds(dictation.state);
  return (
    <>
      <Button
        iconOnly
        shape="circle"
        className="composer-tool-button composer-toolbar-control"
        aria-label={busy ? "Cancel transcription" : "Cancel recording"}
        title="Cancel"
        shortcut="Esc"
        onClick={dictation.cancel}
      >
        <X size={ICON.LG} />
      </Button>
      <RecordingLine readLevel={dictation.readLevel} busy={busy} />
      <span className="composer-dictation__stamp">{clock(seconds)}</span>
      <Tooltip label="Stop and add the text" shortcut={shortcutCaps("dictate")}>
        <Button
          variant="bare"
          onClick={dictation.press}
          disabled={busy}
          aria-label="Stop and add the text"
          className="board-composer__send hover:opacity-90 active:scale-[0.97]"
        >
          <Check size={ICON.LG} />
        </Button>
      </Tooltip>
    </>
  );
}

function useSeconds(state: DictationState): number {
  const startedAt = state.kind === DICTATION_STATE_KIND.recording ? state.startedAt : undefined;
  const [seconds, setSeconds] = useState(0);
  useVisibilityPoll(
    () => {
      if (startedAt !== undefined) setSeconds(Math.floor((performance.now() - startedAt) / 1000));
    },
    startedAt === undefined ? null : 250,
    { runNow: false, restartOn: [startedAt] }
  );
  return state.kind === DICTATION_STATE_KIND.transcribing
    ? Math.floor(state.clip.durationMs / 1000)
    : seconds;
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
