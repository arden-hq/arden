import { UI_ROLE } from "@/stores/types";
import { formatClock, formatDayClock } from "@arden-hq/std/time";
import { useRef, useState } from "react";
import type { HomeEvidence, HomeLetter as Letter } from "@arden-hq/protocol/runs";
import { navigateNewChat } from "@/actions/navigation";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { Markdown, ProseLink } from "@/components/ui/Markdown";
import { useStore } from "@/stores";
import { toolTitle } from "@/domain/activity/toolTitle";
import { NEW_CHAT_DRAFT_KEY } from "@/stores/composer-draft";
import { segmentOfferId } from "@/features/home/hooks/useHomeProposals";
import { OfferLink } from "./HomeOffer";
import { quoted } from "@arden-hq/std/count";

function evidenceText(source: HomeEvidence): string {
  switch (source.kind) {
    case "task":
      return `${source.title}\n\n${source.summary}`;
    case "run":
      return source.error ?? source.text;
    case "approval":
      return source.preview ?? `Wants to use ${quoted(toolTitle(source.tool_name))}.`;
    case "question":
      return [source.question.content.prompt, source.question.content.detail]
        .filter(Boolean)
        .join("\n\n");
    case "offer":
      return `${source.offer.text}\n\n${source.offer.why}`;
  }
}

function cardText(source: HomeEvidence): string {
  return source.kind === "offer"
    ? `**${source.offer.item?.title ?? source.offer.text}**\n\n${source.offer.why}`
    : evidenceText(source);
}

const clock = (at: string) => formatDayClock(new Date(at), new Date());

function askAbout(source: HomeEvidence): void {
  useStore.getState().patchComposerDraft(NEW_CHAT_DRAFT_KEY, {
    replyTo: [{ messageId: source.id, role: UI_ROLE.assistant, content: evidenceText(source) }]
  });
  void navigateNewChat().then(() =>
    requestAnimationFrame(() =>
      document.getElementById("message-input")?.focus({ preventScroll: true })
    )
  );
}

function EvidenceCardLink({ source, text }: { source: HomeEvidence; text: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLAnchorElement>(null);
  return (
    <>
      <a
        ref={anchor}
        href="#"
        role="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        className="mission-control__letter-link"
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
        ariaLabel="What happened"
        size="md"
        className="mission-control__evidence"
        closeOnScroll
      >
        {/* The fade marks words cut off; text that fits keeps its last line. */}
        <div
          className="mission-control__evidence-body"
          ref={(node) => {
            // oxlint-disable-next-line arden/source-contracts -- a popover's fade has no toggle; its height is CSS
            node?.toggleAttribute("data-clipped", node.scrollHeight > node.clientHeight + 1);
          }}
        >
          <Markdown content={cardText(source)} />
        </div>
        <div className="mission-control__evidence-foot">
          <time dateTime={source.at}>{clock(source.at)}</time>
          {/* The card opens on Ask Arden, its one control. */}
          <Button
            size="sm"
            variant="secondary"
            autoFocus
            onClick={() => {
              setOpen(false);
              askAbout(source);
            }}
          >
            Ask Arden
          </Button>
        </div>
      </AnchoredPopover>
    </>
  );
}

export function HomeLetter({ letter }: { letter: Letter }) {
  const sources = new Map(letter.sources.map((source) => [source.id, source]));
  if (letter.body.paragraphs.length === 0) return null;
  return (
    <article
      className="mission-control__letter"
      aria-label="Letter from Arden"
      data-run-id={letter.run_id}
    >
      {letter.body.paragraphs.map((paragraph, index) => (
        <p className="mission-control__letter-body" key={index}>
          {paragraph.map((segment, segmentIndex) => {
            if (segment.href) {
              return (
                <ProseLink
                  key={segmentIndex}
                  href={segment.href}
                  className="mission-control__letter-link"
                >
                  {segment.text}
                </ProseLink>
              );
            }
            const source = segment.source_id ? sources.get(segment.source_id) : undefined;
            if (!source) return segment.text;
            const card = (
              <EvidenceCardLink key={segmentIndex} source={source} text={segment.text} />
            );
            const offerId = segmentOfferId(segment, sources);
            return offerId === undefined ? (
              card
            ) : (
              <OfferLink key={segmentIndex} offerId={offerId} text={segment.text} fallback={card} />
            );
          })}
        </p>
      ))}
      <footer className="mission-control__letter-meta">
        <time dateTime={letter.generated_at} title={new Date(letter.generated_at).toLocaleString()}>
          {formatClock(new Date(letter.generated_at))}
        </time>
      </footer>
    </article>
  );
}
