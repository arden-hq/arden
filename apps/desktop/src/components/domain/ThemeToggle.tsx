import { useEffect, useState } from "react";
import { useStore } from "@/stores";

export function useIsDark(): boolean {
  const theme = useStore((s) => s.prefs.theme);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches
  );
  useEffect(() => {
    if (theme !== "system") return;
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [theme]);
  return theme === "dark" || (theme === "system" && systemDark);
}
