import { memo, useMemo } from "react";
import { useReducedMotionConfig } from "motion/react";
import { visit, EXIT } from "unist-util-visit";
import { markdownProcessorFor, type MarkdownProcessor } from "@/lib/markdown/markdownProcessor";
import type { Components } from "react-markdown";
import type { Root as MarkdownRoot } from "mdast";
import type { PluggableList } from "unified";
import { MarkdownContent } from "@/components/ui/MarkdownContent";
import { createReferenceBlocks } from "@/components/ui/streamingReferenceBlocks";
import { healStreamingTail } from "@/components/ui/streamingMarkdownTail";
import { FenceTail } from "@/components/ui/markdownFences";
import { ROOT_CONTENT_TYPE } from "@/lib/protocolValues/misc";

interface StreamingMarkdownProps {
  readonly components: Components;
  readonly rehypePlugins: PluggableList;
  readonly remarkPlugins: PluggableList;
  readonly source: string;
  readonly healTail?: boolean | undefined;
}

export const StreamingMarkdown = memo(function StreamingMarkdown({
  components,
  rehypePlugins,
  remarkPlugins,
  source,
  healTail = true
}: StreamingMarkdownProps) {
  const reducedMotion = useReducedMotionConfig();
  const processor = useMemo(
    () => markdownProcessorFor({ components, remarkPlugins, rehypePlugins }),
    [components, remarkPlugins, rehypePlugins]
  );
  const split = useMemo(() => createStreamingSplitter(processor), [processor]);
  const blocks = split(source, healTail);
  return blocks.map((block, index) => (
    <StreamingMarkdownBlock
      key={index}
      components={components}
      content={block.content}
      syntax={block.syntax}
      rehypePlugins={rehypePlugins}
      remarkPlugins={remarkPlugins}
      tail={healTail && index === blocks.length - 1}
      streaming={healTail && !reducedMotion && index === blocks.length - 1}
      sharedCacheKey={healTail && index === blocks.length - 1 ? null : (block.cacheKey ?? null)}
    />
  ));
});

const StreamingMarkdownBlock = memo(function StreamingMarkdownBlock({
  components,
  content,
  rehypePlugins,
  remarkPlugins,
  syntax,
  sharedCacheKey,
  streaming,
  tail
}: Omit<StreamingMarkdownProps, "source" | "healTail"> & {
  readonly content: string;
  readonly syntax?: MarkdownRoot | undefined;
  readonly sharedCacheKey: string | null;
  readonly streaming: boolean;
  readonly tail: boolean;
}) {
  return (
    <FenceTail value={tail ? content : undefined}>
      <MarkdownContent
        components={components}
        rehypePlugins={rehypePlugins}
        remarkPlugins={remarkPlugins}
        content={content}
        syntax={syntax}
        sharedCacheKey={sharedCacheKey}
        streaming={streaming}
      />
    </FenceTail>
  );
});

function createStreamingSplitter(processor: MarkdownProcessor) {
  const referenceBlocks = createReferenceBlocks({ processor });
  let references = false;
  let previous = "";
  let completed: StreamingBlock[] = [];
  let offset = 0;
  let sharedContext = false;
  let table: { prefix: string; header: string; start: number } | undefined;
  return (source: string, healTail: boolean): StreamingBlock[] => {
    if (references) {
      const blocks = referenceBlocks({ source, healTail });
      if (blocks) return blocks;
      references = false;
    }
    if (table && source.startsWith(table.prefix)) {
      const probe = table.header + source.slice(table.prefix.length);
      const syntax = processor.parse(probe);
      const node = syntax.children[0];
      if (
        syntax.children.length === 1 &&
        node?.type === ROOT_CONTENT_TYPE.table &&
        node.children.length > 1
      ) {
        const lastRow = node.children.at(-1)?.position?.start.offset;
        if (lastRow !== undefined) {
          table = {
            ...table,
            prefix: source.slice(0, table.prefix.length + lastRow - table.header.length)
          };
          previous = source;
          return [...completed, { content: source.slice(table.start) }];
        }
      }
    }
    table = undefined;
    if (sharedContext || !source.startsWith(previous)) {
      completed = [];
      offset = 0;
    }
    let result = splitStreamingBlocks(source.slice(offset), healTail, processor);
    if (result.sharedContext && offset > 0) {
      completed = [];
      offset = 0;
      result = splitStreamingBlocks(source, healTail, processor);
    }
    if (result.table)
      table = {
        prefix: source.slice(0, offset + result.table.rowStart),
        header: result.table.header,
        start: offset + result.table.start
      };
    if (result.sharedContext) {
      const blocks = referenceBlocks({ source, initialSyntax: result.blocks[0]?.syntax, healTail });
      if (blocks) {
        references = true;
        return blocks;
      }
    }
    const stable = result.blocks.slice(0, -1);
    completed = [...completed, ...stable];
    offset += stable.reduce((length, block) => length + block.content.length, 0);
    previous = source;
    sharedContext = result.sharedContext;
    return [...completed, ...result.blocks.slice(-1)];
  };
}

interface StreamingBlock {
  readonly content: string;
  readonly syntax?: MarkdownRoot | undefined;
  readonly cacheKey?: string;
}

function splitStreamingBlocks(
  source: string,
  healTail: boolean,
  processor: MarkdownProcessor
): {
  blocks: StreamingBlock[];
  sharedContext: boolean;
  table?: { header: string; start: number; rowStart: number };
} {
  const syntax = processor.parse(source);
  let sharedContext = false;
  visit(syntax, ["definition", "footnoteDefinition"], () => {
    sharedContext = true;
    return EXIT;
  });
  if (sharedContext) return { blocks: [{ content: source, syntax }], sharedContext };
  let healFrom: number | undefined;
  const contentEnd = source.trimEnd().length;
  visit(syntax, ["paragraph", "heading"], (node) => {
    if ((node.position?.end.offset ?? -1) >= contentEnd) healFrom = node.position?.start.offset;
  });
  const blocks: StreamingBlock[] = [];
  let start = 0;
  for (const node of syntax.children.slice(1)) {
    const boundary = node.position?.start.offset;
    if (boundary === undefined) continue;
    const content = source.slice(start, boundary);
    blocks.push({ content, cacheKey: content });
    start = boundary;
  }
  if (start < source.length) {
    const tail = source.slice(start);
    const healing =
      healTail && healFrom !== undefined && !/\n[ \t]*\n[ \t]*$/.test(tail)
        ? source.slice(start, healFrom) + healStreamingTail(source.slice(healFrom))
        : tail;
    blocks.push({
      content: healing,
      cacheKey: healing,
      ...(blocks.length === 0 && healing === source ? { syntax } : {})
    });
  }
  const last = syntax.children.at(-1);
  if (last?.type === ROOT_CONTENT_TYPE.table && last.children.length > 1) {
    const tableStart = last.position?.start.offset;
    const rowStart = last.children.at(-1)?.position?.start.offset;
    const headerEnd = source.indexOf("\n", last.children[0]?.position?.end.offset ?? source.length);
    const delimiterEnd = headerEnd < 0 ? -1 : source.indexOf("\n", headerEnd + 1);
    if (tableStart !== undefined && rowStart !== undefined && delimiterEnd >= 0) {
      return {
        blocks,
        sharedContext,
        table: { header: source.slice(tableStart, delimiterEnd + 1), start: tableStart, rowStart }
      };
    }
  }
  return { blocks, sharedContext };
}
