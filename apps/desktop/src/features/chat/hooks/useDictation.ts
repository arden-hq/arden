import { after } from "@/lib/dom/schedule";
import { useCallback, useReducer, useRef, useState, type RefObject } from "react";
import { transcribeAudio } from "@/api/settings";
import { speechBridge } from "@/lib/desktop/bridge";
import { blobBase64 } from "@/lib/dom/blobBase64";
import { useStore } from "@/stores";
import {
  encodeWav,
  readSpeechResult,
  SPEECH_SAMPLE_RATE,
  type SpeechResult,
  SPEECH_RESULT_KIND
} from "@/lib/desktop/speech";
import { renderDraft } from "@/features/chat/lib/mentionEditor";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { rmsOf } from "@/features/chat/lib/dictationLine";
import {
  DICTATION_IDLE,
  dictationTakesEscape,
  dictationTold,
  reduceDictation,
  type DictationClip,
  type DictationState,
  DICTATION_STATE_KIND
} from "@/features/chat/lib/dictation";
import { registerDictationHost } from "@/features/chat/lib/dictationRequest";
import { useEventListener } from "@/lib/react/useEventListener";
import { useTimeout } from "@/lib/react/useTimeout";
import { useSubscription } from "@/lib/react/useSubscription";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import { DICTATION_ENGINE } from "@/stores/pref-types";
import { RECORDING_STATE } from "@/lib/desktop/bridgeValues";
import { KEY } from "@/lib/dom/keys";
import { DOM_EXCEPTION_NAME } from "@/lib/dom/domErrors";

const PREPARING_AFTER_MS = 600;
const TOLD_MS = 4_000;
const RECORD_TYPE = "audio/webm;codecs=opus";

export interface Dictation {
  readonly state: DictationState;
  readonly preparing: boolean;
  readonly readLevel: () => number;
  readonly press: () => void;
  readonly cancel: () => void;
}

export function useDictation(
  editor: RefObject<HTMLDivElement | null>,
  { enabled }: { enabled: boolean }
): Dictation {
  const [state, dispatch] = useReducer(reduceDictation, DICTATION_IDLE);
  useTimeout(() => dispatch({ type: "quiet" }), dictationTold(state) ? TOLD_MS : null, {
    restartOn: [state]
  });
  const live = useRef<Recording | undefined>(undefined);
  const prepared = useRef<Promise<SpeechResult> | undefined>(undefined);
  const [preparing, setPreparing] = useState(false);
  const caret = useRef<Range | undefined>(undefined);
  const stateRef = useLatest(state);

  const release = useCallback(() => {
    live.current?.close();
    live.current = undefined;
  }, []);

  const start = useCallback(async () => {
    dispatch({ type: "start" });
    caret.current = caretIn(editor.current);
    try {
      const recording = await openRecording();
      if (stateRef.current.kind !== DICTATION_STATE_KIND.starting) return recording.close();
      live.current = recording;
      if (useStore.getState().prefs.dictationEngine === DICTATION_ENGINE.mac)
        if (prepared.current === undefined) prepared.current = prepareSpeech();
      dispatch({ type: "opened", at: performance.now() });
    } catch (error) {
      dispatch({ type: "refused", reason: refusalOf(error) });
    }
  }, [editor, stateRef]);

  const stop = useCallback(async () => {
    const recording = live.current;
    const now = stateRef.current;
    if (!recording || now.kind !== DICTATION_STATE_KIND.recording) return;
    live.current = undefined;
    const clip = await recording.finish(performance.now() - now.startedAt);
    dispatch({ type: "stopped", clip });
  }, [stateRef]);

  const press = useCallback(() => {
    switch (stateRef.current.kind) {
      case DICTATION_STATE_KIND.idle:
      case DICTATION_STATE_KIND.blocked:
        void start();
        return;
      case DICTATION_STATE_KIND.recording:
        void stop();
        return;
      case DICTATION_STATE_KIND.failed:
        dispatch({ type: "retry" });
        return;
      case DICTATION_STATE_KIND.starting:
      case DICTATION_STATE_KIND.transcribing:
        return;
    }
  }, [start, stop, stateRef]);

  const cancel = useCallback(() => {
    release();
    dispatch({ type: "cancel" });
  }, [release]);

  const clip = state.kind === DICTATION_STATE_KIND.transcribing ? state.clip : undefined;
  useAsyncWork(
    (signal) => {
      if (!clip) return;
      signal.addEventListener("abort", () => setPreparing(false));
      const answer = async (): Promise<SpeechResult> => {
        if (useStore.getState().prefs.dictationEngine === DICTATION_ENGINE.chatgpt)
          return transcribeWithChatGpt(clip, signal);
        const ready = prepared.current ?? prepareSpeech();
        prepared.current = ready;
        const slow = after(PREPARING_AFTER_MS, () => {
          if (!signal.aborted) setPreparing(true);
        });
        const readiness = await ready;
        slow();
        if (!signal.aborted) setPreparing(false);
        if (readiness.kind !== SPEECH_RESULT_KIND.ready) {
          prepared.current = undefined;
          return readiness;
        }
        return transcribeClip(clip);
      };
      return answer().then((result) => {
        if (signal.aborted) return;
        switch (result.kind) {
          case SPEECH_RESULT_KIND.text:
            dispatch({ type: "transcribed" });
            if (result.text.trim()) insertAt(editor.current, caret.current, result.text.trim());
            return;
          case SPEECH_RESULT_KIND.denied:
          case SPEECH_RESULT_KIND.unavailable:
            dispatch({
              type: "unusable",
              reason: result.kind === SPEECH_RESULT_KIND.denied ? "speechDenied" : "noSpeechModel"
            });
            break;
          case SPEECH_RESULT_KIND.ready:
          case SPEECH_RESULT_KIND.failed:
            dispatch({ type: "failed" });
            break;
        }
      });
    },
    [clip, editor]
  );

  const takesEscape = dictationTakesEscape(state);
  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.key !== KEY.escape || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    },
    { capture: true, enabled: takesEscape }
  );

  useSubscription(() => {
    if (!enabled) return;
    return registerDictationHost(() => {
      const el = editor.current;
      if (
        el &&
        document.activeElement !== el &&
        stateRef.current.kind === DICTATION_STATE_KIND.idle
      ) {
        el.focus();
        placeCaretAtEnd(el);
      }
      press();
    });
  }, [editor, press, enabled]);

  useOnMount(() => release);

  const readLevel = useCallback(() => live.current?.level() ?? 0, []);
  return { state, preparing, readLevel, press, cancel };
}

interface Recording {
  level: () => number;
  finish: (durationMs: number) => Promise<DictationClip>;
  close: () => void;
}

async function openRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true }
  });
  const recorder = new MediaRecorder(stream, { mimeType: RECORD_TYPE });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  recorder.start();
  const close = () => {
    if (recorder.state !== RECORDING_STATE.inactive) recorder.stop();
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
  return {
    level: () => {
      analyser.getFloatTimeDomainData(samples);
      return rmsOf(samples);
    },
    finish: (durationMs) =>
      new Promise((resolve) => {
        recorder.onstop = () => {
          resolve({ blob: new Blob(chunks, { type: "audio/webm" }), durationMs });
          for (const track of stream.getTracks()) track.stop();
          void context.close();
        };
        recorder.stop();
      }),
    close
  };
}

function refusalOf(error: unknown) {
  return error instanceof DOMException &&
    (error.name === DOM_EXCEPTION_NAME.notAllowedError ||
      error.name === DOM_EXCEPTION_NAME.securityError)
    ? ("denied" as const)
    : ("unavailable" as const);
}

async function prepareSpeech(): Promise<SpeechResult> {
  const bridge = speechBridge();
  if (!bridge) return { kind: "unavailable", message: "No speech recognition here." };
  return readSpeechResult(await bridge.prepare().catch(() => undefined));
}

async function transcribeClip(clip: DictationClip): Promise<SpeechResult> {
  const bridge = speechBridge();
  if (!bridge) return { kind: "unavailable", message: "No speech recognition here." };
  try {
    return readSpeechResult(await bridge.transcribe(await wavOf(clip.blob)));
  } catch {
    return { kind: "failed", message: "Could not read the recording." };
  }
}

async function transcribeWithChatGpt(
  clip: DictationClip,
  signal: AbortSignal
): Promise<SpeechResult> {
  try {
    const base64 = await blobBase64(clip.blob);
    return {
      kind: "text",
      text: await transcribeAudio({ mediaType: "audio/webm", base64, signal })
    };
  } catch {
    return { kind: "failed", message: "ChatGPT could not transcribe the recording." };
  }
}

async function wavOf(blob: Blob): Promise<Uint8Array> {
  const context = new OfflineAudioContext(1, 1, SPEECH_SAMPLE_RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const samples = audio.getChannelData(channel);
    for (let index = 0; index < mono.length; index += 1)
      mono[index] = (mono[index] ?? 0) + (samples[index] ?? 0) / audio.numberOfChannels;
  }
  return encodeWav(mono);
}

function caretIn(el: HTMLElement | null): Range | undefined {
  const selection = window.getSelection();
  if (!el || !selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  return el.contains(range.startContainer) ? range.cloneRange() : undefined;
}

function insertAt(el: HTMLElement | null, at: Range | undefined, text: string): void {
  if (!el) return;
  el.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = at && el.contains(at.startContainer) ? at : endOf(el);
  selection.removeAllRanges();
  selection.addRange(range);
  const lead = document.createRange();
  lead.setStart(el, 0);
  lead.setEnd(range.startContainer, range.startOffset);
  const before = lead.toString();
  const words = before.length > 0 && !/\s$/u.test(before) ? ` ${text}` : text;
  const span = document.createElement("span");
  span.className = "composer-dictated";
  renderDraft(span, words, [], []);
  document.execCommand("insertHTML", false, span.outerHTML);
}

function endOf(el: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  return range;
}
