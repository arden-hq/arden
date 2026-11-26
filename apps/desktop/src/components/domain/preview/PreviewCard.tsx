import type { ReactNode } from "react";
import { markdownWords } from "@arden-hq/protocol/chat";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { AgentLinkPeek } from "./AgentLinkPeek";
import type { PreviewKind } from "./previewTarget";
import {
  PREVIEW_PHASE_KIND,
  type PreviewPhase
} from "@/components/domain/preview/PreviewCardValues";
import { PREVIEW_DATA_KIND } from "@/components/domain/preview/previewSources";

export interface PreviewCitation {
  readonly link: string;
  readonly mention: string;
}

function citedLine(source: string | undefined, citation: PreviewCitation): string | undefined {
  const target = citation.link.replace(/^\[\[/, "").replace(/(\|.*)?\]\]$/, "");
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const written = new RegExp(`\\[\\[${escaped}(?:[#|][^\\]]*)?\\]\\]`);
  const line = source?.split("\n").find((entry) => written.test(entry));
  return line === undefined ? undefined : markdownWords(line);
}

const CITATION_LEAD = 28;
const CITATION_TAIL = 140;

function citedText(context: string, mention: string): ReactNode {
  const text = context.replace(/\s+/g, " ").trim();
  const needle = mention.trim();
  const at = needle === "" ? -1 : text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return text;
  const end = at + needle.length;
  let from = Math.max(0, at - CITATION_LEAD);
  if (from > 0) {
    const space = text.indexOf(" ", from);
    from = space >= 0 && space < at ? space + 1 : from;
  }
  const to = Math.min(text.length, end + CITATION_TAIL);
  return (
    <>
      {from > 0 && "…"}
      {text.slice(from, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end, to)}
      {to < text.length && "…"}
    </>
  );
}

const NOUN: Record<PreviewKind, string> = {
  session: "chat",
  task: "Task",
  task_file: "file",
  space: "Space",
  automation: "Automation",
  memory: "page"
};

export function PreviewCard({
  kind,
  label,
  phase,
  citations
}: {
  kind: PreviewKind;
  label: ReactNode;
  phase: PreviewPhase;
  citations?: readonly PreviewCitation[] | undefined;
}): React.JSX.Element {
  if (phase.kind === PREVIEW_PHASE_KIND.ready && phase.data.kind === PREVIEW_DATA_KIND.agent)
    return <AgentLinkPeek key={phase.data.session.session_id} session={phase.data.session} />;
  const data =
    phase.kind === PREVIEW_PHASE_KIND.ready && phase.data.kind === PREVIEW_DATA_KIND.object
      ? phase.data
      : undefined;
  const cited = (citations ?? []).flatMap((citation) => {
    const line = citedLine(data?.source, citation);
    return line === undefined ? [] : [{ line, mention: citation.mention }];
  });
  return (
    <>
      <header className="object-preview__head">
        <b>
          <BlurSwap swapKey={data?.title ?? ""} className="max-w-full">
            <span className="object-preview__title">{data?.title ?? label}</span>
          </BlurSwap>
        </b>
        {data?.meta && <small>{data.meta}</small>}
      </header>
      {cited.map((citation, index) => (
        <p key={index} className="object-preview__excerpt object-preview__citation">
          {citedText(citation.line, citation.mention)}
        </p>
      ))}
      {cited.length === 0 && (data === undefined || data.body !== undefined) && (
        <BlurSwap variant="block" swapKey={phase.kind}>
          {phase.kind === PREVIEW_PHASE_KIND.loading && (
            <SkeletonGroup className="object-preview__lines">
              <Skeleton height="0.75rem" />
              <Skeleton height="0.75rem" width="72%" />
            </SkeletonGroup>
          )}
          {phase.kind === PREVIEW_PHASE_KIND.missing && (
            <p className="object-preview__state">Couldn’t find this {NOUN[kind]}.</p>
          )}
          {phase.kind === PREVIEW_PHASE_KIND.error && (
            <p className="object-preview__state">Couldn’t load this {NOUN[kind]}.</p>
          )}
          {data?.body && <p className="object-preview__excerpt">{data.body}</p>}
        </BlurSwap>
      )}
      {(data?.space || data?.where) && (
        <footer className="object-preview__foot">
          {data.space && <SpaceName spaceKey={data.space.key}>{data.space.title}</SpaceName>}
          {data.space && data.where && ", "}
          {data.where}
        </footer>
      )}
    </>
  );
}
