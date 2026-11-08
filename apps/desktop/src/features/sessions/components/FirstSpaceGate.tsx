import { useEffect } from "react";
import { NewSpaceModal } from "@/features/sessions/components/NewSpaceModal";
import { useStore } from "@/stores";

export function FirstSpaceGate() {
  const none = useStore((s) => s.spaces.overview?.spaces.length === 0);
  const some = useStore((s) => (s.spaces.overview?.spaces.length ?? 0) > 0);
  const onboarding = useStore((s) => s.prefs.onboarding);
  const setPref = useStore((s) => s.setPref);
  useEffect(() => {
    if (onboarding === "space" && some) setPref("onboarding", "done");
  }, [onboarding, some, setPref]);
  return <NewSpaceModal first open={none} onClose={() => undefined} />;
}
