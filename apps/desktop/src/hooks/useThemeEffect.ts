import { afterFrames, type Cancel } from "@/lib/dom/schedule";
import { useMirror } from "@/lib/react/useMirror";
import { useStore } from "@/stores";
import { useIsDark } from "@/components/domain/ThemeToggle";
import { applyAccentPalette } from "@/lib/theme/palettes";
import { setRootSwitch } from "@/lib/dom/rootRules";

let settleTheme: Cancel | undefined;

function repaintWithoutTransitions(mutate: () => void): void {
  const root = document.documentElement;
  setRootSwitch("themeSwitching", "");
  mutate();
  void root.offsetHeight;
  settleTheme?.();
  settleTheme = afterFrames(2, () => setRootSwitch("themeSwitching", undefined));
}

function applyDarkMode(dark: boolean): void {
  const root = document.documentElement;
  repaintWithoutTransitions(() => {
    root.dataset.theme = dark ? "dark" : "light";
  });
}

export function useThemeEffect(): void {
  const dark = useIsDark();
  const accent = useStore((s) => s.prefs.accent);

  useMirror(dark, applyDarkMode);
  useMirror(accent, (palette) => repaintWithoutTransitions(() => applyAccentPalette(palette)));
}
