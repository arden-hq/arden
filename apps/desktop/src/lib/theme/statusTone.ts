export type StatusTone = "ok" | "warn" | "bad" | "accent" | "neutral" | "quiet" | "ink";

const TONE = {
  success: "success",
  warning: "warning",
  danger: "danger",
  neutral: "neutral"
} as const;
type Tone = (typeof TONE)[keyof typeof TONE];

export function statusToneOf(tone: Tone): StatusTone {
  switch (tone) {
    case TONE.success:
      return "ok";
    case TONE.warning:
      return "warn";
    case TONE.danger:
      return "bad";
    case TONE.neutral:
      return "neutral";
  }
}
