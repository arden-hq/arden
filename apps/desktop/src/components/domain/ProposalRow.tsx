import { sessionById } from "@/stores/session-sets";
import { useState } from "react";
import type { TaskProposal, TaskProposalRetirementEvidence } from "@arden-hq/protocol/proposals";
import type { SpaceTaskSource } from "@arden-hq/protocol/spaces/work";
import { signalSourceBrand, signalSourceLabel } from "@arden-hq/protocol/signals";
import { BrandMark } from "@/components/brand/BrandMark";
import { Disclosure } from "@/components/ui/Disclosure";
import { Button } from "@/components/ui/Button";
import { CardContent, CardFoot } from "@/components/ui/CardParts";
import { InlineError } from "@/components/ui/InlineError";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { memoryPageByRef, useMemoryLinkIndex } from "@/components/domain/memoryLinkIndex";
import { linksBridge } from "@/lib/desktop/bridge";
import { ICON } from "@/lib/theme/icons";
import { formatTimeInWords } from "@/lib/format/format";
import { navigateToMemory, navigateToTaskSource } from "@/actions/navigation";
import { useStore } from "@/stores";
import { openTaskPeek } from "@/stores/tasks";
import {
  proposalIssueMessage,
  proposalStartState,
  putOffProposal,
  refreshProposalReview,
  recheckProposal,
  skipProposal,
  offerTakesChoice,
  useProposalReview,
  useProposalStore
} from "@/stores/proposals";
import { usePreview } from "@/components/domain/preview/usePreview";
import type { PreviewTarget } from "@/components/domain/preview/previewTarget";
import { useUsableSpaces } from "./proposalSpaces";
import { keepFocusInDockCard } from "./dockFocus";
import { SpacePill } from "./SpacePill";
import "@/components/ui/ask.css";

export function ProposalRow({
  proposal,
  state,
  mutable,
  onStart
}: {
  proposal: TaskProposal;
  state: "offered" | "starting";
  mutable: boolean;
  onStart: (spaceId: string | undefined) => void;
}): React.JSX.Element {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const usable = useUsableSpaces();
  const conflict = useProposalStore((s) => s.conflicts.get(proposal.proposal_id));
  const failed = useProposalStore((s) => s.failed.has(proposal.proposal_id));
  const reviewEntry = useProposalReview(proposal.place === "space" ? proposal.proposal_id : null);
  const activeReview = proposal.place === "space" ? reviewEntry : undefined;
  const startState = proposalStartState(
    proposal,
    proposal.place === "space" ? conflict : undefined,
    activeReview
  );
  let issue = proposalIssueMessage(proposal, conflict, activeReview);
  if (failed)
    issue =
      startState === "blocked"
        ? "Couldn’t recheck that. Try again."
        : "Couldn’t save that. Try again.";
  const busy = !offerTakesChoice(state);
  const runs = proposal.owner === "worker";
  const verb = runs ? "Start" : "Add";
  const pending = runs ? "Starting…" : "Adding…";
  let actionLabel = verb;
  if (startState === "blocked")
    actionLabel = activeReview?.phase === "error" ? "Retry check" : "Recheck suggestion";
  else if (startState === "rechecking") actionLabel = "Checking…";
  const spaces = proposal.place === "space" ? [] : usable;
  const spaceId = (spaces.find((space) => space.space_id === picked) ?? spaces[0])?.space_id;
  const needsSpace = proposal.place !== "space";
  return (
    <div
      className="proposal-offer"
      data-proposal={proposal.proposal_id}
      data-state={state}
      data-conflicted={conflict !== undefined || undefined}
    >
      <div className="proposal-offer__intro" data-column="">
        <b className="proposal-offer__title">{proposal.text}</b>
        <div className="proposal-offer__summary" data-column="">
          <p className="proposal-offer__sum">
            <InlineMarkup text={proposal.capture.reason} />
          </p>
          {proposal.signal && <SignalLine signal={proposal.signal} />}
        </div>
      </div>
      {(issue || failed) && (
        <div className="proposal-offer__status" data-column="">
          <InlineError tone="muted">{issue || "Couldn’t save that. Try again."}</InlineError>
        </div>
      )}
      <CardContent
        kind="proposal"
        actions={
          <CardFoot>
            <Button
              size="sm"
              variant="primary"
              disabled={
                !mutable ||
                busy ||
                startState === "rechecking" ||
                (startState === "ready" && needsSpace && spaceId === undefined)
              }
              onClick={() =>
                startState === "blocked"
                  ? void (
                      activeReview?.phase === "error"
                        ? refreshProposalReview(proposal.proposal_id)
                        : recheckProposal(proposal)
                    ).catch(() => undefined)
                  : onStart(needsSpace ? spaceId : undefined)
              }
              aria-label={`${actionLabel}: ${proposal.text}`}
            >
              {busy ? pending : actionLabel}
            </Button>
            {needsSpace && (
              <SpacePill
                options={spaces.map((space) => ({ id: space.space_id, name: space.name }))}
                value={spaceId}
                label="Space"
                title="Which Space it lands on"
                disabled={busy}
                onPick={setPicked}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={!mutable || busy}
              onClick={(event) => {
                keepFocusInDockCard(event.currentTarget);
                putOffProposal(proposal);
              }}
              aria-label={`Not now: ${proposal.text}`}
            >
              Not now
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!mutable || busy}
              onClick={(event) => {
                keepFocusInDockCard(event.currentTarget);
                skipProposal(proposal);
              }}
              aria-label={`Skip: ${proposal.text}`}
            >
              Skip
            </Button>
          </CardFoot>
        }
      >
        <Disclosure label="Instructions" lazy>
          <Instructions proposal={proposal} />
        </Disclosure>
      </CardContent>
    </div>
  );
}

export function RetirementEvidence({
  evidence
}: {
  evidence: ReadonlyArray<TaskProposalRetirementEvidence>;
}): React.JSX.Element[] {
  return evidence.map((record, index) => (
    <span key={index}>
      {index > 0 && ", "}
      <RetirementLink record={record} />
    </span>
  ));
}

function SourceButton({
  target,
  onClick,
  children
}: {
  target: PreviewTarget | undefined;
  onClick: () => void;
  children: string;
}) {
  const preview = usePreview(target, { label: children });
  return (
    <>
      <button type="button" className="proposal-source" onClick={onClick} {...preview.triggerProps}>
        {children}
      </button>
      {preview.card}
    </>
  );
}

function RetirementLink({ record }: { record: TaskProposalRetirementEvidence }) {
  const chatName = useStore((state) =>
    record.kind === "chat"
      ? sessionById(state.sessions, record.session_id)?.name?.trim()
      : undefined
  );
  switch (record.kind) {
    case "chat":
      return (
        <SourceButton
          target={{ kind: "session", ref: record.session_id }}
          onClick={() =>
            void navigateToTaskSource({
              kind: "chat",
              session_id: record.session_id,
              turn_id: record.turn_id,
              revision: record.turn_id
            })
          }
        >
          {chatName || record.label || "a chat"}
        </SourceButton>
      );
    case "memory":
      return <MemorySourceName pageRef={record.page_ref} />;
    case "task":
      return (
        <SourceButton
          target={{ kind: "task", id: record.item_id }}
          onClick={() => openTaskPeek(record.item_id)}
        >
          {record.label}
        </SourceButton>
      );
    case "connection_item": {
      const url = record.url;
      if (url === null) return <>{record.label}</>;
      return (
        <SourceButton target={undefined} onClick={() => void linksBridge().openExternal(url)}>
          {record.label}
        </SourceButton>
      );
    }
  }
}

function SignalLine({ signal }: { signal: NonNullable<TaskProposal["signal"]> }) {
  const label = signalSourceLabel(signal.source);
  return (
    <p className="proposal-offer__signal">
      <span title={`From ${label}`}>
        <BrandMark slug={signalSourceBrand(signal.source)} label={label} size={ICON.SM} />
      </span>
      <span className="proposal-offer__signal-text">
        {[signal.from, signal.title].filter(Boolean).join(", ")}
      </span>
    </p>
  );
}

function Instructions({ proposal }: { proposal: TaskProposal }) {
  const paragraphs = (proposal.body ?? "").split(/\n\s*\n/).filter((part) => part.trim() !== "");
  return (
    <div className="proposal-offer__inst">
      {paragraphs.length > 0 && (
        <>
          <span className="proposal-offer__key">What Arden will be told</span>
          {paragraphs.map((paragraph, index) => (
            <p key={index}>
              <InlineMarkup text={paragraph} />
            </p>
          ))}
        </>
      )}
      <span className="proposal-offer__key">Sources</span>
      <ul>
        {proposal.sources.map((source, index) => (
          <li key={index}>
            <SourceName source={source} />
          </li>
        ))}
        <li>
          Suggested
          <span className="proposal-offer__faint">
            {formatTimeInWords(Date.parse(proposal.created_at))}
          </span>
        </li>
      </ul>
    </div>
  );
}

function MemorySourceName({ pageRef }: { pageRef: string }) {
  const page = memoryPageByRef(useMemoryLinkIndex(), pageRef);
  return (
    <SourceButton
      target={page?.path === undefined ? undefined : { kind: "memory", path: page.path }}
      onClick={() => void navigateToMemory(page?.path)}
    >
      {page?.name ?? "a Memory page"}
    </SourceButton>
  );
}

function SourceName({ source }: { source: SpaceTaskSource }) {
  const chatName = useStore((state) =>
    source.kind === "chat"
      ? sessionById(state.sessions, source.session_id)?.name?.trim()
      : undefined
  );
  switch (source.kind) {
    case "chat":
      return (
        <SourceButton
          target={{ kind: "session", ref: source.session_id }}
          onClick={() => void navigateToTaskSource(source)}
        >
          {chatName || "a chat"}
        </SourceButton>
      );
    case "memory":
      return <MemorySourceName pageRef={source.page_ref} />;
    case "task":
      return (
        <SourceButton
          target={{ kind: "task", id: source.item_id }}
          onClick={() => openTaskPeek(source.item_id)}
        >
          a Task
        </SourceButton>
      );
    case "space":
      return <>this Space</>;
    case "connection_item":
      return <>an item from your connections</>;
  }
}
