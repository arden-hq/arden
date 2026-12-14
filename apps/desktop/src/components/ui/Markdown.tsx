import clsx from "clsx";
import { stripBubbleBreaks, stripCitationMarkers } from "@arden-hq/protocol/chat";
import { InlineError } from "@/components/ui/InlineError";
import { PendingLayout } from "@/components/ui/PendingLayout";
import { appBridge } from "@/lib/desktop/bridge";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { showNotice } from "@/lib/toast/toast";
import { Suspense, type AnchorHTMLAttributes, type ComponentProps } from "react";

type Renderer = typeof import("@/components/ui/MarkdownRenderer");
type MarkdownProps = ComponentProps<Renderer["Markdown"]>;
type SourceProps = ComponentProps<Renderer["SourceReferences"]>;

const plain = {
  Markdown: PlainMarkdown,
  ProseLink: PlainLink,
  SourceReferences: UnavailableSources
};

let renderer: Renderer | typeof plain | undefined;
const markdownReady = import("@/components/ui/MarkdownRenderer")
  .catch((error: unknown) => {
    reportActionFailure("load text formatting", error);
    showNotice({
      title: "Couldn’t load text formatting",
      action: { label: "Reload window", onClick: () => void appBridge().reload() }
    });
    return plain;
  })
  .then((module) => {
    renderer = module;
    return module;
  });

const LazyMarkdown = lazyComponent(() => markdownReady.then((module) => module.Markdown));
const LazySources = lazyComponent(() => markdownReady.then((module) => module.SourceReferences));
const LazyProseLink = lazyComponent(() => markdownReady.then((module) => module.ProseLink));

export function Markdown(props: MarkdownProps): React.JSX.Element {
  if (renderer !== undefined) return <renderer.Markdown {...props} />;
  return (
    <Suspense fallback={props.streaming ? <PendingLayout /> : <PlainMarkdown {...props} />}>
      <LazyMarkdown {...props} />
    </Suspense>
  );
}

function PlainMarkdown({ content, className, column }: MarkdownProps): React.JSX.Element {
  const text = stripBubbleBreaks(stripCitationMarkers(content));
  if (text.trim() === "") return <PendingLayout />;
  return (
    <div
      className={clsx("md typeset typeset-notes", className)}
      data-column={column ? "" : undefined}
    >
      <div className="whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}

function PlainLink({
  children,
  className
}: AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  return <span className={className}>{children}</span>;
}

export function ProseLink(props: AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  if (renderer !== undefined) return <renderer.ProseLink {...props} />;
  return (
    <Suspense fallback={<PlainLink {...props} />}>
      <LazyProseLink {...props} />
    </Suspense>
  );
}

function UnavailableSources(): React.JSX.Element {
  return <InlineError tone="muted">Couldn’t read source details.</InlineError>;
}

export function SourceReferences(props: SourceProps): React.JSX.Element {
  if (renderer !== undefined) return <renderer.SourceReferences {...props} />;
  return (
    <Suspense fallback={<PendingLayout />}>
      <LazySources {...props} />
    </Suspense>
  );
}
