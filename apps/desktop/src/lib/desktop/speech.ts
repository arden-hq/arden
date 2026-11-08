import { isRecord } from "@arden-hq/std/json";

export type SpeechResult =
  | { readonly kind: "ready"; readonly locale: string }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "unavailable"; readonly message: string }
  /** macOS refused speech recognition (only before macOS 26). */
  | { readonly kind: "denied"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

/** @internal */
export interface SpeechBridge {
  prepare: () => Promise<unknown>;
  transcribe: (wav: Uint8Array) => Promise<unknown>;
}

export function readSpeechResult(value: unknown): SpeechResult {
  if (!isRecord(value)) return { kind: "failed", message: "No answer from speech recognition." };
  const { kind, text, locale, message } = value;
  if (kind === "ready" && typeof locale === "string") return { kind, locale };
  if (kind === "text" && typeof text === "string") return { kind, text };
  if (
    (kind === "unavailable" || kind === "denied" || kind === "failed") &&
    typeof message === "string"
  )
    return { kind, message };
  return { kind: "failed", message: "No answer from speech recognition." };
}

export const SPEECH_SAMPLE_RATE = 16_000;

export function encodeWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SPEECH_SAMPLE_RATE, true);
  view.setUint32(28, SPEECH_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return bytes;
}
