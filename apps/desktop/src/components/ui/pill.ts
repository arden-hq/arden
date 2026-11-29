export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "bad";

export type PillAttributesResult = {
  readonly className: "badge";
  readonly "data-tone": BadgeTone;
  readonly "data-size": "lg";
  readonly "data-shape": "pill";
  readonly "data-variant": "filled";
  readonly "data-icon": true | undefined;
};

export function pillAttributes({
  tone = "neutral",
  icon = false
}: {
  tone?: BadgeTone;
  icon?: boolean;
}): PillAttributesResult {
  return {
    className: "badge",
    "data-tone": tone,
    "data-size": "lg",
    "data-shape": "pill",
    "data-variant": "filled",
    "data-icon": icon || undefined
  } as const;
}
