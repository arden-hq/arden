import type { ReactNode } from "react";
import { markdownWords } from "@arden-hq/protocol/chat";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { AgentLinkPeek } from "./AgentLinkPeek";
import type { PreviewKind } from "./previewTarget";
import type { PreviewData } from "./previewSources";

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
  if (phase.kind === "ready" && phase.data.kind === "agent")
    return <AgentLinkPeek key={phase.data.session.session_id} session={phase.data.session} />;
  const data = phase.kind === "ready" && phase.data.kind === "object" ? phase.data : undefined;
  const cited = (citations ?? []).flatMap((citation) => {
    const line = citedLine(data?.source, citation);
    return line === undefined ? [] : [{ line, mention: citation.mention }];
  });
  return (
    <>
      <header className="min-w-0 grid gap-0.5">
        <b className="min-w-0 text-ink [font:var(--weight-semibold)_var(--text-body)/1.3_var(--sans)] tracking-[var(--tracking-title)]">
          <BlurSwap swapKey={data?.title ?? ""} className="max-w-full">
            <span className="line-clamp-2 [overflow-wrap:anywhere]">{data?.title ?? label}</span>
          </BlurSwap>
        </b>
        {data?.meta && (
          <small className="truncate text-muted [font:var(--type-meta)]">{data.meta}</small>
        )}
      </header>
      {cited.map((citation, index) => (
        <p
          key={index}
          className="object-preview__citation my-0 line-clamp-5 text-ink text-base leading-[var(--leading-body)]"
        >
          {citedText(citation.line, citation.mention)}
        </p>
      ))}
      {cited.length === 0 && (data === undefined || data.body !== undefined) && (
        <BlurSwap variant="block" swapKey={phase.kind}>
          {phase.kind === "loading" && (
            <SkeletonGroup className="grid gap-1.5 py-0.5">
              <Skeleton height="0.75rem" />
              <Skeleton height="0.75rem" width="72%" />
            </SkeletonGroup>
          )}
          {phase.kind === "missing" && (
            <p className="my-0 text-muted [font:var(--weight-heading)_var(--text-label)/1.5_var(--sans)] text-pretty">
              Couldn’t find this {NOUN[kind]}.
            </p>
          )}
          {phase.kind === "error" && (
            <p className="my-0 text-muted [font:var(--weight-heading)_var(--text-label)/1.5_var(--sans)] text-pretty">
              Couldn’t load this {NOUN[kind]}.
            </p>
          )}
          {data?.body && (
            <p className="my-0 line-clamp-5 text-ink text-base leading-[var(--leading-body)]">
              {data.body}
            </p>
          )}
        </BlurSwap>
      )}
      {(data?.space || data?.where) && (
        <footer className="truncate text-muted [font:var(--type-meta)]">
          {data.space && <SpaceName spaceKey={data.space.key}>{data.space.title}</SpaceName>}
          {data.space && data.where && ", "}
          {data.where}
        </footer>
      )}
    </>
  );
}

export type PreviewPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: PreviewData }
  | { readonly kind: "none" }
  | { readonly kind: "missing" }
  | { readonly kind: "error" };
