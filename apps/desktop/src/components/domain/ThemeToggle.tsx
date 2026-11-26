import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useStore } from "@/stores";

export function useIsDark(): boolean {
  const theme = useStore((s) => s.prefs.theme);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  return theme === "dark" || (theme === "system" && systemDark);
}
