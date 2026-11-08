export type StatusTone = "ok" | "warn" | "bad" | "accent" | "neutral" | "quiet" | "ink";

export function statusToneOf(tone: "success" | "warning" | "danger" | "neutral"): StatusTone {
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
