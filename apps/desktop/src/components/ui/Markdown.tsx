import clsx from "clsx";
import { stripBubbleBreaks, stripCitationMarkers } from "@arden-hq/protocol/chat";
import { PendingLayout } from "@/components/ui/PendingLayout";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { Suspense, type AnchorHTMLAttributes, type ComponentProps } from "react";

type Renderer = typeof import("@/components/ui/MarkdownRenderer");

let renderer: Renderer | null = null;
const markdownReady: Promise<Renderer> = import("@/components/ui/MarkdownRenderer").then(
  (module) => {
    renderer = module;
    return module;
  }
);

const LazyMarkdown = lazyComponent(() => markdownReady.then((module) => module.Markdown));
const LazySources = lazyComponent(() => markdownReady.then((module) => module.SourceReferences));
const LazyProseLink = lazyComponent(() => markdownReady.then((module) => module.ProseLink));

export function Markdown(props: ComponentProps<Renderer["Markdown"]>): React.JSX.Element {
  if (renderer !== null) return <renderer.Markdown {...props} />;
  return (
    <Suspense
      fallback={
        props.streaming ? (
          <PendingLayout />
        ) : (
          <PlainMarkdown content={props.content} className={props.className} />
        )
      }
    >
      <LazyMarkdown {...props} />
    </Suspense>
  );
}

function PlainMarkdown({
  content,
  className
}: {
  readonly content: string;
  readonly className: string | undefined;
}): React.JSX.Element {
  const text = stripBubbleBreaks(stripCitationMarkers(content));
  if (text.trim() === "") return <PendingLayout />;
  return (
    <div className={clsx("md typeset typeset-notes", className)}>
      <div className="whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}

export function ProseLink(props: AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  if (renderer !== null) return <renderer.ProseLink {...props} />;
  return (
    <Suspense fallback={<a {...props} />}>
      <LazyProseLink {...props} />
    </Suspense>
  );
}

export function SourceReferences(
  props: ComponentProps<Renderer["SourceReferences"]>
): React.JSX.Element {
  if (renderer !== null) return <renderer.SourceReferences {...props} />;
  return (
    <Suspense fallback={<PendingLayout />}>
      <LazySources {...props} />
    </Suspense>
  );
}
