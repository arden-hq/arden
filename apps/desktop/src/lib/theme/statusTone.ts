export type StatusTone = "ok" | "warn" | "bad" | "accent" | "neutral" | "quiet" | "ink";

type Tone = "success" | "warning" | "danger" | "neutral";

export function statusToneOf(tone: Tone): StatusTone {
  switch (tone) {
    case "success":
      return "ok";
    case "warning":
      return "warn";
    case "danger":
      return "bad";
    case "neutral":
      return "neutral";
  }
}
