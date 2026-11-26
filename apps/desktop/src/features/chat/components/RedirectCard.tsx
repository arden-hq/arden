import type { ValueTable } from "@/lib/valueTable";
import { useState } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { Check } from "@/components/icons";
import { InlineError } from "@/components/ui/InlineError";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { ICON } from "@/lib/theme/icons";
import {
  ROUTE_FADE_TRANSITION,
  DISSOLVE_OUT,
  EXIT_FAST,
  MOTION,
  REDUCED_SETTLED,
  RISE_IN,
  RISE_SETTLED
} from "@/lib/motion/tokens";
import { useOpenedNavigationStore, type NavigationRequest } from "@/stores/navigation-request";

type CardState =
  | { phase: "offered" }
  | { phase: "opened" }
  | { phase: "dismissed" }
  | { phase: "unavailable"; error: string };

const CARD_STATE_PHASE: ValueTable<CardState["phase"]> = {
  unavailable: "unavailable",
  offered: "offered",
  opened: "opened",
  dismissed: "dismissed"
};

function usePhaseMotion() {
  const reducedMotion = useReducedMotionConfig();
  return {
    initial: reducedMotion ? { opacity: 0 } : RISE_IN,
    animate: reducedMotion ? REDUCED_SETTLED : RISE_SETTLED,
    exit: reducedMotion
      ? { opacity: 0, transition: { duration: MOTION.reduced } }
      : { ...DISSOLVE_OUT, transition: EXIT_FAST },
    transition: reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION
  };
}

function OpenedPill({ label }: { label: string }) {
  const phaseMotion = usePhaseMotion();
  return (
    <motion.div className="flex" {...phaseMotion}>
      <Badge tone="neutral" icon={<Check size={ICON.XS} aria-hidden />}>
        Opened, {label}
      </Badge>
    </motion.div>
  );
}

function OfferCard({
  request,
  error,
  onOpen,
  onDismiss
}: {
  request: NavigationRequest;
  error?: string | undefined;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const phaseMotion = usePhaseMotion();
  const isPresent = useIsPresent();
  const Icon = DESTINATION_ICONS[request.destination.kind];
  return (
    <motion.section
      className="board-redirect"
      aria-label="Suggested destination"
      aria-hidden={!isPresent || undefined}
      inert={!isPresent || undefined}
      {...phaseMotion}
    >
      <div className="board-redirect__card chat-card rounded-panel border border-line">
        <span className="grid h-4 w-4 place-items-center rounded-icon bg-surface-soft text-muted">
          <Icon size={ICON.XS} aria-hidden />
        </span>
        <span className="chat-card-title col-start-2 min-w-0 break-words">{request.label}</span>

        {error && (
          <div className="board-redirect__status">
            <InlineError tone="muted">{error}</InlineError>
          </div>
        )}

        <div className="board-redirect__actions">
          <Button variant="quiet" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
          {!error && (
            <Button variant="primary" size="sm" onClick={onOpen}>
              Open
            </Button>
          )}
        </div>
      </div>
    </motion.section>
  );
}

export function RedirectCard({
  toolCallId,
  request,
  navigate = navigateToAppDestinationRef
}: {
  toolCallId?: string;
  request: NavigationRequest;
  navigate?: typeof navigateToAppDestinationRef;
}): React.JSX.Element {
  const [picked, setState] = useState<CardState>({ phase: "offered" });
  const openedLive = useOpenedNavigationStore(
    (s) => toolCallId !== undefined && s.toolCallIds.has(toolCallId)
  );
  const state: CardState =
    openedLive && picked.phase === CARD_STATE_PHASE.offered ? { phase: "opened" } : picked;

  const take = async () => {
    const result = await navigate(request.destination);
    setState(result.ok ? { phase: "opened" } : { phase: "unavailable", error: result.error });
  };

  return (
    <AnimatePresence mode="wait" initial={false}>
      {state.phase === CARD_STATE_PHASE.opened && <OpenedPill key="opened" label={request.label} />}
      {state.phase !== CARD_STATE_PHASE.opened && state.phase !== CARD_STATE_PHASE.dismissed && (
        <OfferCard
          key="offer"
          request={request}
          error={state.phase === CARD_STATE_PHASE.unavailable ? state.error : undefined}
          onOpen={() => void take()}
          onDismiss={() => setState({ phase: "dismissed" })}
        />
      )}
    </AnimatePresence>
  );
}
