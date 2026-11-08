import { useEffect } from "react";
import { useStore, type ThemeChoice } from "@/stores";
import { applyAccentPalette } from "@/lib/theme/palettes";
import { setRootSwitch } from "@/lib/dom/rootRules";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function resolveDark(choice: ThemeChoice): boolean {
  if (choice === "dark") return true;
  if (choice === "light") return false;
  return window.matchMedia(DARK_QUERY).matches;
}

function repaintWithoutTransitions(mutate: () => void): void {
  const root = document.documentElement;
  setRootSwitch("themeSwitching", "");
  mutate();
  void root.offsetHeight;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      setRootSwitch("themeSwitching", undefined);
    });
  });
}

function applyDarkMode(choice: ThemeChoice): void {
  const root = document.documentElement;
  const dark = resolveDark(choice);
  repaintWithoutTransitions(() => {
    root.dataset.theme = dark ? "dark" : "light";
  });
}

export function useThemeEffect(): void {
  const theme = useStore((s) => s.prefs.theme);
  const accent = useStore((s) => s.prefs.accent);

  useEffect(() => {
    applyDarkMode(theme);
    if (theme !== "system") return;
    const mql = window.matchMedia(DARK_QUERY);
    const onChange = () => applyDarkMode("system");
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [theme]);

  useEffect(() => {
    repaintWithoutTransitions(() => applyAccentPalette(accent));
  }, [accent]);
}
