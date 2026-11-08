import { useEffect } from "react";
import { useStore, type CornerProfile } from "@/stores";
import { setRootSwitch } from "@/lib/dom/rootRules";

function applyCornerProfile(profile: CornerProfile): void {
  const root = document.documentElement;
  root.classList.add("radius-transitioning");
  void root.offsetHeight;

  setRootSwitch("corners", profile);

  window.setTimeout(() => root.classList.remove("radius-transitioning"), 200);
}

export function useCornerProfileEffect(): void {
  const cornerProfile = useStore((s) => s.prefs.cornerProfile);

  useEffect(() => {
    applyCornerProfile(cornerProfile);
  }, [cornerProfile]);
}
