import { HomeOfferLayout } from "@/components/layout/HomeLayout";
import { formatClock, formatDayClock } from "@arden-hq/std/time";
import { useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import { signalSourceBrand, signalSourceLabel } from "@arden-hq/protocol/signals";
import { BrandMark } from "@/components/brand/BrandMark";
import { PROPOSAL_SPACE_MENU_GROUP } from "@/components/domain/SpacePill";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { spaceChoices } from "@/components/domain/space-mark/spaceChoices";
import { usableSpaces } from "@/domain/space/usableSpaces";
import { Button } from "@/components/ui/Button";
import { SplitAction } from "@/components/ui/SplitAction";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { openTaskPeek } from "@/stores/tasks";
import { useMutationState } from "@/hooks/useMutationState";
import { InlineError } from "@/components/ui/InlineError";
import {
  proposalIssueMessage,
  proposalStartState,
  putOffProposal,
  refreshProposalReview,
  recheckProposal,
  skipProposal,
  undoSkip,
  useProposalReview,
  useProposalStore,
  offerTakesChoice,
  OFFER_EXPIRED_NOTE,
  type ProposalRowView
} from "@/stores/proposals";
import {
  offerSignals,
  startHomeProposal,
  useHomeProposalRows,
  useSignalPhase
} from "@/features/home/hooks/useHomeProposals";

export function OfferLink({
  offerId,
  text,
  fallback
}: {
  offerId: string;
  text: string;
  fallback: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLAnchorElement>(null);
  const row = useHomeProposalRows().find((item) => item.proposal.proposal_id === offerId);
  const signal = useSignalPhase(offerSignals(row?.state));
  if (row === undefined || row.state === "held") return fallback;
  return (
    <>
      <a
        ref={anchor}
        href="#"
        role="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={clsx(
          "mission-control__letter-link",
          signal !== "plain" && "mission-control__offer-sig",
          signal === "done" && "is-done"
        )}
        onClick={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
      >
        {text}
      </a>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        role="dialog"
        ariaLabel="Suggestion"
        size="md"
        className="home-offer-card"
        closeOnScroll
        dismissGroup={PROPOSAL_SPACE_MENU_GROUP}
      >
        <OfferCard row={row} onClose={() => setOpen(false)} />
      </AnchoredPopover>
    </>
  );
}

export function HomeTodayOffers({ rows }: { rows: readonly ProposalRowView[] }) {
  return (
    <article
      className="mission-control__letter mission-control__since"
      aria-label="Since the last letter"
    >
      {rows.map(({ proposal }) => (
        <p className="mission-control__letter-body" key={proposal.proposal_id}>
          {proposal.signal && `${sentence(proposal.signal.title)} `}
          <OfferLink offerId={proposal.proposal_id} text={proposal.text} fallback={proposal.text} />
          {endsSentence(proposal.text) ? "" : "."}
        </p>
      ))}
    </article>
  );
}

const endsSentence = (text: string) => /[.!?…]$/.test(text.trim());
const sentence = (text: string) => (endsSentence(text) ? text.trim() : `${text.trim()}.`);

function sender(signal: NonNullable<TaskProposal["signal"]>): string {
  const name = signal.from?.replace(/\s*<[^>]*>\s*/g, " ").trim();
  return name || signalSourceLabel(signal.source);
}

function when(at: string, now: Date = new Date()): string {
  const date = new Date(at);
  return date.toDateString() === now.toDateString() ? formatClock(date) : formatDayClock(date, now);
}

function keepFocusInCard(button: HTMLElement): void {
  button.closest<HTMLElement>('[role="dialog"]')?.focus();
}

function OfferCard({ row, onClose }: { row: ProposalRowView; onClose: () => void }) {
  const { proposal, state } = row;
  const id = proposal.proposal_id;
  const conflict = useProposalStore((s) => s.conflicts.get(id));
  const failed = useProposalStore((s) => s.failed.has(id));
  const reviewEntry = useProposalReview(proposal.place === "space" ? id : null);
  const { error, fail } = useMutationState();
  const what = (proposal.body ?? "").split(/\n\s*\n/)[0]?.trim();
  const startState = proposalStartState(
    proposal,
    proposal.place === "space" ? conflict : undefined,
    proposal.place === "space" ? reviewEntry : undefined
  );
  let issue = proposalIssueMessage(
    proposal,
    conflict,
    proposal.place === "space" ? reviewEntry : undefined
  );
  if (failed)
    issue =
      startState === "blocked"
        ? "Couldn’t recheck that. Try again."
        : "Couldn’t save that. Try again.";
  const note = error ?? issue ?? null;
  return (
    <HomeOfferLayout>
      <p className="home-offer-card__source">
        {proposal.signal && (
          <BrandMark
            slug={signalSourceBrand(proposal.signal.source)}
            label={signalSourceLabel(proposal.signal.source)}
            size={ICON.SM}
          />
        )}
        <span>
          {proposal.signal ? `${sender(proposal.signal)}, ` : "Suggested at "}
          {when(proposal.created_at)}
        </span>
      </p>
      <p className="home-offer-card__title">{proposal.signal?.title ?? proposal.text}</p>
      {(state === "offered" || state === "later" || state === "starting") && what && (
        <p className="home-offer-card__what">
          <InlineMarkup text={what} />
        </p>
      )}
      <OfferCardFoot
        row={row}
        onClose={onClose}
        onError={fail}
        startState={startState}
        reviewReadError={reviewEntry?.phase === "error"}
      />
      {note && <InlineError>{note}</InlineError>}
    </HomeOfferLayout>
  );
}

function OfferCardFoot({
  row,
  onClose,
  onError,
  startState,
  reviewReadError
}: {
  row: ProposalRowView;
  onClose: () => void;
  onError: (error: string | null) => void;
  startState: "ready" | "blocked" | "rechecking";
  reviewReadError: boolean;
}) {
  const { proposal, state } = row;
  const id = proposal.proposal_id;
  const recordOrder = useStore((s) => s.spaces.recordOrder);
  const recordsById = useStore((s) => s.spaces.recordsById);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const verb = proposal.owner === "worker" ? "Start" : "Add";
  const needsSpace = proposal.place !== "space";
  const spaces = needsSpace
    ? usableSpaces(recordOrder.flatMap((spaceId) => recordsById[spaceId] ?? []))
    : [];
  const space = spaces.find((row) => row.space_id === picked) ?? spaces[0];
  let stateLabel: string | null = null;
  if (startState === "blocked") stateLabel = reviewReadError ? "Retry check" : "Recheck suggestion";
  else if (startState === "rechecking") stateLabel = "Checking…";
  const actionLabel: ReactNode =
    stateLabel ??
    (space ? (
      <>
        {verb} on <SpaceName spaceKey={space.space_id}>{space.name}</SpaceName>
      </>
    ) : (
      verb
    ));
  switch (state) {
    case "held":
    case "retired":
      return null;
    case "expired":
      return <p className="home-offer-card__state">{OFFER_EXPIRED_NOTE}.</p>;
    case "later":
      return (
        <p className="home-offer-card__state">
          {proposal.put_off_until === null
            ? "Put off."
            : `Put off until ${when(proposal.put_off_until)}.`}
        </p>
      );
    case "started": {
      const name = proposal.space_id === null ? undefined : recordsById[proposal.space_id]?.name;
      const itemId = proposal.item_id;
      return (
        <p className="home-offer-card__state">
          {verb === "Start" ? "Started" : "Added"}
          {name ? ` on ${name}.` : "."}
          {itemId !== null && (
            <Button
              variant="ghost"
              size="2xs"
              textRole="inline"
              onClick={() => {
                onClose();
                openTaskPeek(itemId);
              }}
            >
              Open the Task
            </Button>
          )}
        </p>
      );
    }
    case "skipping":
    case "skipped":
      return (
        <p className="home-offer-card__state">
          Skipped.
          {state === "skipping" && (
            <Button
              variant="ghost"
              size="2xs"
              textRole="inline"
              onClick={(event) => {
                keepFocusInCard(event.currentTarget);
                undoSkip(id);
              }}
            >
              Undo
            </Button>
          )}
        </p>
      );
    case "starting":
      return (
        <p className="home-offer-card__state">
          <span className="dp-running-text">
            {verb === "Start" ? "Starting" : "Adding"}
            {space && (
              <>
                {" on "}
                <SpaceName spaceKey={space.space_id}>{space.name}</SpaceName>
              </>
            )}
            …
          </span>
        </p>
      );
    case "offered":
      return (
        <div className="home-offer-card__bar">
          <SplitAction
            disabled={
              !offerTakesChoice(state) ||
              startState === "rechecking" ||
              (startState === "ready" && needsSpace && space === undefined)
            }
            label={`${stateLabel ?? verb}: ${proposal.text}`}
            onAction={() => {
              onError(null);
              if (startState === "blocked") {
                const request =
                  proposal.place === "space" && reviewReadError
                    ? refreshProposalReview(id)
                    : recheckProposal(proposal);
                void request.then(
                  () => onError(null),
                  () => onError("Couldn’t recheck that. Try again.")
                );
              } else {
                void startHomeProposal(proposal, needsSpace ? space?.space_id : undefined).then(
                  onError
                );
              }
            }}
            menu={
              spaces.length > 1
                ? {
                    label: "Which Space it lands on",
                    expanded: menuAt !== null,
                    onOpen: (event) => setMenuAt(menuAt === null ? menuUnder(event, "start") : null)
                  }
                : undefined
            }
          >
            {actionLabel}
          </SplitAction>
          <ContextMenu
            state={menuAt}
            onClose={() => setMenuAt(null)}
            ariaLabel="Space"
            dismissGroup={PROPOSAL_SPACE_MENU_GROUP}
            entries={spaceChoices(
              spaces.map((row) => ({ key: row.space_id, name: row.name })),
              space?.space_id,
              setPicked
            )}
          />
          <Button
            variant="ghost"
            size="sm"
            className="home-offer-card__quiet"
            disabled={!offerTakesChoice(state)}
            aria-label={`Not now: ${proposal.text}`}
            onClick={() => {
              putOffProposal(proposal);
              onClose();
            }}
          >
            Not now
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="home-offer-card__quiet"
            disabled={!offerTakesChoice(state)}
            aria-label={`Skip: ${proposal.text}`}
            onClick={(event) => {
              keepFocusInCard(event.currentTarget);
              skipProposal(proposal);
            }}
          >
            Skip
          </Button>
        </div>
      );
  }
}
