import { proposalSpaceId } from "@/domain/task/proposalFacts";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import {
  SOURCE_ITEM,
  SOURCE_LINK,
  SOURCE_REVISION,
  SOURCE_TURN
} from "@arden-hq/protocol/spaces/work";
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
import { usableSpaces } from "@/domain/space/usableSpaces";
import type { Space } from "@/api/types";
import { openTaskPeek } from "@/stores/tasks";
import {
  proposalIssueMessage,
  proposalStartState,
  putOffProposal,
  skipProposal,
  offerTakesChoice,
  useProposalStore
} from "@/stores/proposals";
import { usePreview } from "@/components/domain/preview/usePreview";
import type { PreviewTarget } from "@/components/domain/preview/previewTarget";
import { SpacePill } from "./SpacePill";
import "@/components/ui/ask.css";

function useUsableSpaces(): readonly Space[] {
  const recordOrder = useStore((state) => state.spaces.recordOrder);
  const recordsById = useStore((state) => state.spaces.recordsById);
  return usableSpaces(recordOrder.flatMap((spaceId) => recordsById[spaceId] ?? []));
}

function keepFocusInDockCard(button: HTMLElement): void {
  button.closest<HTMLElement>(".ask-dock__card")?.focus({ preventScroll: true });
}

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
  const inSpace = proposalSpaceId(proposal) !== null;
  const conflict = useProposalStore((s) => s.conflicts.get(proposal.proposal_id));
  const failed = useProposalStore((s) => s.failed.has(proposal.proposal_id));
  const startState = proposalStartState(proposal, inSpace ? conflict : undefined);
  const issue = failed
    ? "Couldn’t save that. Try again."
    : proposalIssueMessage(proposal, conflict);
  const busy = !offerTakesChoice(state);
  const runs = proposal.owner === "worker";
  const verb = runs ? "Start" : "Add";
  const pending = runs ? "Starting…" : "Adding…";
  const spaces = inSpace ? [] : usable;
  const spaceId = (spaces.find((space) => space.space_id === picked) ?? spaces[0])?.space_id;
  const needsSpace = !inSpace;
  return (
    <div
      className="proposal-offer"
      data-proposal={proposal.proposal_id}
      data-state={state}
      data-conflicted={conflict !== undefined || undefined}
    >
      <div className="flex flex-col gap-0.5" data-column="">
        <b className="block min-w-0 type-chat-title text-ink [overflow-wrap:anywhere]">
          {proposal.text}
        </b>
        <div className="flex flex-col gap-1" data-column="">
          <p className="my-0 type-body text-ink-soft [text-wrap:pretty] [overflow-wrap:anywhere]">
            <InlineMarkup text={proposal.capture.reason} />
          </p>
          {proposal.signal.kind === "signal" && <SignalLine signal={proposal.signal} />}
        </div>
      </div>
      {(issue || failed) && (
        <div className="pt-1" data-column="">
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
                startState === "blocked" ||
                (needsSpace && spaceId === undefined)
              }
              onClick={() => onStart(needsSpace ? spaceId : undefined)}
              aria-label={`${verb}: ${proposal.text}`}
            >
              {busy ? pending : verb}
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

const trimmedName = (session: { readonly name: SessionName } | undefined): string | undefined =>
  session === undefined ? undefined : nameText(session.name)?.trim();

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
      <button
        type="button"
        className="text-ink-soft font-medium underline decoration-[color-mix(in_oklab,currentColor_35%,transparent)] underline-offset-[3px] cursor-pointer hover:text-ink focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] focus-visible:rounded-hair"
        onClick={onClick}
        {...preview.triggerProps}
      >
        {children}
      </button>
      {preview.card}
    </>
  );
}

function RetirementLink({ record }: { record: TaskProposalRetirementEvidence }) {
  const chatName = useStore((state) =>
    record.kind === "chat" ? trimmedName(sessionById(state.sessions, record.session_id)) : undefined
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
              turn:
                record.turn.kind === SOURCE_TURN.turn
                  ? { kind: SOURCE_TURN.turn, turn_id: record.turn.turn_id }
                  : { kind: SOURCE_TURN.whole_chat },
              revision:
                record.turn.kind === SOURCE_TURN.turn
                  ? { kind: SOURCE_REVISION.recorded, revision: record.turn.turn_id }
                  : { kind: SOURCE_REVISION.unrecorded }
            })
          }
        >
          {chatName || (record.label.kind === "named" ? record.label.name : "") || "a chat"}
        </SourceButton>
      );
    case "memory":
      return <MemorySourceName pageRef={record.page_ref} />;
    case "task":
      return (
        <SourceButton
          target={{ kind: "task", task: { item_id: record.item_id } }}
          onClick={() => openTaskPeek(record.item_id)}
        >
          {record.label}
        </SourceButton>
      );
    case "connection_item": {
      if (record.link.kind !== "linked") return <>{record.label}</>;
      const url = record.link.url;
      return (
        <SourceButton target={undefined} onClick={() => void linksBridge().openExternal(url)}>
          {record.label}
        </SourceButton>
      );
    }
  }
}

function SignalLine({
  signal
}: {
  signal: Extract<TaskProposal["signal"], { readonly kind: "signal" }>;
}) {
  const label = signalSourceLabel(signal.source);
  return (
    <p className="flex items-center gap-1.5 min-w-0 my-0 type-meta text-muted [&>:first-child]:inline-flex [&>:first-child]:flex-none">
      <span title={`From ${label}`}>
        <BrandMark slug={signalSourceBrand(signal.source)} label={label} size={ICON.SM} />
      </span>
      <span className="min-w-0 truncate">
        {[signal.from.kind === "named" ? signal.from.name : "", signal.title]
          .filter(Boolean)
          .join(", ")}
      </span>
    </p>
  );
}

function Instructions({ proposal }: { proposal: TaskProposal }) {
  const paragraphs = (proposal.body.kind === "detailed" ? proposal.body.text : "")
    .split(/\n\s*\n/)
    .filter((part) => part.trim() !== "");
  return (
    <div className="mt-3 border-t border-line pt-3 type-body leading-[var(--leading-reading)] text-ink-soft [overflow-wrap:anywhere] [&_p]:mt-0 [&_p]:mb-2 [&_ul]:grid [&_ul]:gap-1 [&_ul]:my-0 [&_ul]:p-0 [&_ul]:list-none">
      {paragraphs.length > 0 && (
        <>
          <span className="block mt-2.5 mb-1 first:mt-0 type-meta-strong text-muted">
            What Arden will be told
          </span>
          {paragraphs.map((paragraph, index) => (
            <p key={index}>
              <InlineMarkup text={paragraph} />
            </p>
          ))}
        </>
      )}
      <span className="block mt-2.5 mb-1 first:mt-0 type-meta-strong text-muted">Sources</span>
      <ul>
        {proposal.sources.map((source, index) => (
          <li key={index}>
            <SourceName source={source} />
          </li>
        ))}
        <li>
          Suggested
          <span className="ml-1 text-muted">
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
    source.kind === "chat" ? trimmedName(sessionById(state.sessions, source.session_id)) : undefined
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
          target={{ kind: "task", task: { item_id: source.item_id } }}
          onClick={() => openTaskPeek(source.item_id)}
        >
          a Task
        </SourceButton>
      );
    case "space":
      return <>this Space</>;
    case "connection_item": {
      if (source.item.kind !== SOURCE_ITEM.recorded) return <>an item from your connections</>;
      const service = signalSourceLabel(source.item.source);
      const title = source.item.title.trim();
      const label = title !== "" ? `${service}: ${title}` : service;
      if (source.item.link.kind !== SOURCE_LINK.linked) return <>{label}</>;
      const url = source.item.link.url;
      return (
        <SourceButton target={undefined} onClick={() => void linksBridge().openExternal(url)}>
          {label}
        </SourceButton>
      );
    }
  }
}
