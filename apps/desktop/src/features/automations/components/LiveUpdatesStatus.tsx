import { useIsPresent } from "motion/react";
import { useStore } from "@/stores";
import { DISTANCE, RISE_IN } from "@/lib/motion/tokens";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { InlineError } from "@/components/ui/InlineError";

const FROM_ABOVE = { ...RISE_IN, y: -DISTANCE.entry };

/** Fixed top-center toast: it drops in from the top edge it hangs off and
 *  dissolves on the quicker popover exit. Retry stops taking clicks the moment
 *  it leaves. Centering lives on the CSS `translate` property (Tailwind), so
 *  motion's `transform` composes with it instead of replacing it. */
export function LiveUpdatesStatus({
  retry
}: {
  readonly retry: () => void;
}): React.JSX.Element | null {
  const failed = useStore((state) => state.connected && state.automationStream.phase === "failed");
  const isPresent = useIsPresent();
  if (!failed && isPresent) return null;
  return (
    <PresenceRise
      className="fixed left-1/2 top-3 z-[var(--z-toast)] flex -translate-x-1/2 items-center gap-3 rounded-control border border-line bg-surface/95 px-3 py-1.5 shadow-sm backdrop-blur"
      from={FROM_ABOVE}
    >
      <InlineError tone="muted" onRetry={retry}>
        Live updates are unavailable.
      </InlineError>
    </PresenceRise>
  );
}
