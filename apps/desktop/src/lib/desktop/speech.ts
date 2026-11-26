import { isRecord } from "@arden-hq/std/json";

export const SPEECH_RESULT_KIND = {
  text: "text",
  failed: "failed",
  unavailable: "unavailable",
  ready: "ready",
  denied: "denied"
} as const;

type Kind = typeof SPEECH_RESULT_KIND;

export type SpeechResult =
  | { readonly kind: Kind["ready"]; readonly locale: string }
  | { readonly kind: Kind["text"]; readonly text: string }
  | { readonly kind: Kind["unavailable"]; readonly message: string }
  | { readonly kind: Kind["denied"]; readonly message: string }
  | { readonly kind: Kind["failed"]; readonly message: string };

export function readSpeechResult(value: unknown): SpeechResult {
  if (!isRecord(value)) return { kind: "failed", message: "No answer from speech recognition." };
  const { kind, text, locale, message } = value;
  if (kind === SPEECH_RESULT_KIND.ready && typeof locale === "string") return { kind, locale };
  if (kind === SPEECH_RESULT_KIND.text && typeof text === "string") return { kind, text };
  if (
    (kind === SPEECH_RESULT_KIND.unavailable ||
      kind === SPEECH_RESULT_KIND.denied ||
      kind === SPEECH_RESULT_KIND.failed) &&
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
