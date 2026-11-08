import { memo, useMemo } from "react";
import type { Root as MarkdownRoot } from "mdast";
import {
  markdownProcessorFor,
  type MarkdownProcessorOptions
} from "@/lib/markdown/markdownProcessor";
import { createMarkdownBlock } from "@/lib/markdown/markdownBlock";
import { StreamingText } from "@/components/ui/StreamingText";

export const MarkdownContent = memo(function MarkdownContent({
  content,
  syntax,
  components,
  remarkPlugins,
  rehypePlugins,
  sharedCacheKey = content,
  streaming
}: MarkdownProcessorOptions & {
  readonly content: string;
  readonly syntax?: MarkdownRoot | undefined;
  readonly sharedCacheKey?: string | null | undefined;
  readonly streaming?: boolean | undefined;
}) {
  const render = useMemo(
    () => createMarkdownBlock(markdownProcessorFor({ components, remarkPlugins, rehypePlugins })),
    [components, remarkPlugins, rehypePlugins]
  );
  const view = useMemo(
    () => render(content, syntax, sharedCacheKey ?? undefined),
    [content, render, sharedCacheKey, syntax]
  );
  return streaming === undefined ? (
    view
  ) : (
    <StreamingText active={streaming} components={components} sourceLength={content.length}>
      {view}
    </StreamingText>
  );
});
