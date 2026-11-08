export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "bad";

export function pillAttributes({
  tone = "neutral",
  icon = false
}: {
  tone?: BadgeTone;
  icon?: boolean;
}) {
  return {
    className: "badge",
    "data-tone": tone,
    "data-size": "lg",
    "data-shape": "pill",
    "data-variant": "filled",
    "data-icon": icon || undefined
  } as const;
}
