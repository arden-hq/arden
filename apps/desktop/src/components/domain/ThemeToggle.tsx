import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useStore } from "@/stores";
import { THEME_CHOICE } from "@/stores/pref-types";

export function useIsDark(): boolean {
  const theme = useStore((s) => s.prefs.theme);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  return theme === THEME_CHOICE.dark || (theme === THEME_CHOICE.system && systemDark);
}
