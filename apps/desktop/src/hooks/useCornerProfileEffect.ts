import { after, type Cancel } from "@/lib/dom/schedule";
import { useMirror } from "@/lib/react/useMirror";
import { useStore, type CornerProfile } from "@/stores";
import { setRootSwitch } from "@/lib/dom/rootRules";

let settleCorners: Cancel | undefined;

function applyCornerProfile(profile: CornerProfile): void {
  const root = document.documentElement;
  root.classList.add("radius-transitioning");
  void root.offsetHeight;

  setRootSwitch("corners", profile);

  settleCorners?.();
  settleCorners = after(200, () => root.classList.remove("radius-transitioning"));
}

export function useCornerProfileEffect(): void {
  const cornerProfile = useStore((s) => s.prefs.cornerProfile);

  useMirror(cornerProfile, applyCornerProfile);
}
