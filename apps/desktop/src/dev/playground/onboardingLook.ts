import type { Transition } from "motion/react";
import { DISTANCE, EASE_OUT, EXIT_FAST, HOLD, MOTION, SPRING_LAYOUT } from "@/lib/motion/tokens";
import { ACCENT_PALETTES, DEFAULT_ACCENT } from "@/lib/theme/palettes";
import type { CornerProfile } from "@/stores";

export const WINDOW = { width: 792, height: 536, railWidth: 220 } as const;

export const STAGE_ENTER: Transition = {
  duration: MOTION.base,
  ease: EASE_OUT
};
export const STAGE_EXIT: Transition = EXIT_FAST;

export const STEP_ENTER: Transition = {
  duration: MOTION.base,
  ease: EASE_OUT
};
export const STEP_EXIT: Transition = EXIT_FAST;

export const INTRO_RISE: Transition = {
  duration: MOTION.sheet,
  ease: EASE_OUT
};
export const RAIL_PILL: Transition = SPRING_LAYOUT;
export const INSTANT: Transition = { duration: 0 };

export const BEAT = {
  mark: MOTION.fast,
  title: HOLD.tourDelay,
  subtitle: MOTION.snap,
  action: HOLD.aim
} as const;

export const STEP_TRAVEL = DISTANCE.contentSwap;
export const STEP_HOLD = { check: 750, signIn: 750, restart: 850 } as const;

const SQUIRCLE = {
  cornerShape: "superellipse(1.4)"
};

export const WINDOW_SHELL = {
  ...SQUIRCLE,
  borderRadius: 20,
  width: WINDOW.width,
  height: WINDOW.height,
  background: "var(--shell-bg)",
  boxShadow: "var(--shadow-sheet)"
};

export const RAIL_SURFACE = {
  width: WINDOW.railWidth
};

export const SERIF_HERO = {
  fontFamily: "var(--serif)",
  fontWeight: 400,
  fontSize: 40,
  lineHeight: 1.04,
  letterSpacing: "-0.024em"
};

export const SERIF_STEP = {
  fontFamily: "var(--serif)",
  fontWeight: 400,
  fontSize: 24,
  lineHeight: 1.15,
  letterSpacing: "-0.018em"
};

export const SERIF_ITALIC = {
  fontFamily: "var(--serif)",
  fontWeight: 400,
  fontStyle: "italic" as const,
  fontSize: 21,
  lineHeight: 1.2
};

export const USER_BUBBLE = {
  background: "var(--user-bubble-bg)",
  boxShadow: "var(--shadow-user-bubble)",
  borderRadius: "var(--r-bubble)"
};

export const ASSISTANT_BUBBLE = {
  background: "var(--bubble-fill)",
  boxShadow: "var(--shadow-bubble)",
  borderRadius: "var(--r-bubble)"
};

export function accentVarsOf(accentId: string): Record<string, string> {
  const palette =
    ACCENT_PALETTES.find((entry) => entry.id === accentId) ??
    ACCENT_PALETTES.find((entry) => entry.id === DEFAULT_ACCENT) ??
    ACCENT_PALETTES[0];
  if (palette === undefined) return {};
  const darkOnAccent = palette.dark.onAccent ?? "#ffffff";
  return {
    "--accent": `light-dark(${palette.light.accent}, ${palette.dark.accent})`,
    "--accent-soft": `light-dark(color-mix(in srgb, ${palette.light.accent} 13%, transparent), color-mix(in srgb, ${palette.dark.accent} 16%, transparent))`,
    "--accent-ink": `light-dark(${palette.light.strong}, ${palette.dark.strong})`,
    "--on-accent": `light-dark(#ffffff, ${darkOnAccent})`,
    "--user-bubble-bg": `light-dark(color-mix(in oklab, ${palette.light.accent} 8%, var(--bubble-fill)), color-mix(in oklab, ${palette.dark.accent} 16%, var(--bubble-fill)))`,
    "--user-bubble-border": `light-dark(color-mix(in oklab, ${palette.light.accent} 12%, transparent), color-mix(in oklab, ${palette.dark.accent} 22%, transparent))`,
    "--stage-pool-light": `light-dark(oklch(from ${palette.light.accent} 0.9 min(calc(c * 0.2), 0.028) h / 55%), oklch(from ${palette.dark.accent} 0.7 min(calc(c * 0.55), 0.09) h / 19%))`
  };
}

export function cornerVarsOf(profile: CornerProfile): Record<string, string> {
  if (profile === "square") {
    return {
      "--r-control": "var(--r-control-square)",
      "--r-shell": "var(--r-shell-square)",
      "--r-bubble": "var(--r-shell-square)",
      "--bubble-pad-block": "var(--bubble-pad-square)",
      "--r-stage": "var(--r-shell-square)",
      "--r-menu": "var(--r-menu-square)",
      "--kbd-radius": "var(--r-tag)",
      "--tooltip-radius": "var(--r-tag)"
    };
  }
  return {
    "--r-control": "var(--r-control-round)",
    "--r-shell": "var(--r-shell-round)",
    "--r-bubble": "var(--r-bubble-round)",
    "--bubble-pad-block": "var(--bubble-pad-round)",
    "--r-stage": "14px",
    "--r-menu": "var(--r-menu-round)",
    "--kbd-radius": "var(--r-control)",
    "--tooltip-radius": "var(--r-control)"
  };
}
