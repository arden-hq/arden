import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { useReducedMotionConfig } from "motion/react";
import { visit, EXIT } from "unist-util-visit";
import {
  markdownProcessorFor,
  type MarkdownProcessor,
  type MarkdownProcessorOptions
} from "@/lib/markdown/markdownProcessor";
import { createMarkdownBlock } from "@/lib/markdown/markdownBlock";
import { advanceMarkdownFence, type MarkdownFence } from "@/lib/markdown/markdownFence";
import { MOTION } from "@/lib/motion/tokens";
import type { Components } from "react-markdown";
import type { Definition, Root as MarkdownRoot } from "mdast";
import type { PluggableList } from "unified";
import { FenceTail } from "@/components/ui/markdownFences";

interface StreamingMarkdownProps {
  readonly components: Components;
  readonly rehypePlugins: PluggableList;
  readonly remarkPlugins: PluggableList;
  readonly source: string;
  readonly healTail?: boolean | undefined;
  readonly animateWords?: boolean;
}

interface StreamingBlock {
  readonly content: string;
  readonly syntax?: MarkdownRoot | undefined;
  readonly cacheKey?: string;
}

interface TailScan {
  readonly open: boolean;
  readonly spanEnd: number;
  readonly doubles: number;
  readonly singles: number;
}

interface Arrival {
  readonly start: number;
  readonly end: number;
  readonly at: number;
}

const OPEN_TAIL: TailScan = { open: true, spanEnd: 0, doubles: 0, singles: 0 };
const OPEN_IMAGE = /(?<!\\)!\[[^\]\n]*$|(?<!\\)!\[[^\]\n]*\]\([^)\n]*$/;
const OPEN_LINK = /(?<!\\)\[([^\]\n]+)\]\([^)\n]*$/;
const TRAILING_SPACE = /\s*$/;
const MARKDOWN_MARK = { escape: "\\", backtick: "`", star: "*", displayMath: "$$" } as const;
type MarkdownMark = (typeof MARKDOWN_MARK)[keyof typeof MARKDOWN_MARK];

const MAX_WORDS = 32;
const MAX_DELTA = 256;
const MAX_BLOCK = 4096;
const DURATION_MS = MOTION.sheet * 1000;
const PROSE_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "strong",
  "em",
  "del",
  "a"
]);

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
}): ReactNode {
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

export const StreamingMarkdown = memo(function StreamingMarkdown({
  components,
  rehypePlugins,
  remarkPlugins,
  source,
  animateWords = true,
  healTail = true
}: StreamingMarkdownProps): ReactNode {
  const reducedMotion = useReducedMotionConfig();
  const processor = useMemo(
    () => markdownProcessorFor({ components, remarkPlugins, rehypePlugins }),
    [components, remarkPlugins, rehypePlugins]
  );
  const split = useMemo(() => createStreamingSplitter(processor), [processor]);
  const [settledAtMount] = useState(!healTail);
  const blocks =
    settledAtMount && !healTail ? settledBlocks(processor, source) : split(source, healTail);
  return blocks.map((block, index) => (
    <FenceTail
      key={index}
      value={healTail && index === blocks.length - 1 ? block.content : undefined}
    >
      <MarkdownContent
        components={components}
        rehypePlugins={rehypePlugins}
        remarkPlugins={remarkPlugins}
        content={block.content}
        syntax={block.syntax}
        sharedCacheKey={healTail && index === blocks.length - 1 ? null : (block.cacheKey ?? null)}
        streaming={healTail && animateWords && !reducedMotion && index === blocks.length - 1}
      />
    </FenceTail>
  ));
});

const SETTLED_SPLITS_KEPT = 256;
const settledSplits = new WeakMap<MarkdownProcessor, Map<string, readonly StreamingBlock[]>>();

function settledBlocks(processor: MarkdownProcessor, source: string): readonly StreamingBlock[] {
  const held = settledSplits.get(processor) ?? new Map<string, readonly StreamingBlock[]>();
  settledSplits.set(processor, held);
  const cached = held.get(source);
  if (cached !== undefined) {
    held.delete(source);
    held.set(source, cached);
    return cached;
  }
  const blocks = createStreamingSplitter(processor)(source, false);
  const reusable = blocks.every(
    (block) => block.syntax === undefined || block.cacheKey === block.content
  );
  if (!reusable) return blocks;
  const kept = blocks.map((block) =>
    block.cacheKey === undefined
      ? { content: block.content }
      : { content: block.content, cacheKey: block.cacheKey }
  );
  held.set(source, kept);
  for (const oldest of held.keys()) {
    if (held.size <= SETTLED_SPLITS_KEPT) break;
    held.delete(oldest);
  }
  return kept;
}

function findHealFrom(node: Parameters<typeof visit>[0], contentEnd: number): number | undefined {
  let healFrom: number | undefined;
  visit(node, ["paragraph", "heading"], (candidate) => {
    if ((candidate.position?.end.offset ?? -1) >= contentEnd)
      healFrom = candidate.position?.start.offset;
  });
  return healFrom;
}

function createStreamingSplitter(processor: MarkdownProcessor) {
  const referenceBlocks = createReferenceBlocks(processor);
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
      if (syntax.children.length === 1 && node?.type === "table" && node.children.length > 1) {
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
  const healFrom = findHealFrom(syntax, source.trimEnd().length);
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
  if (last?.type === "table" && last.children.length > 1) {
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

function createReferenceBlocks(
  processor: MarkdownProcessor
): (input: {
  readonly source: string;
  readonly initialSyntax?: MarkdownRoot | undefined;
  readonly healTail?: boolean | undefined;
}) => StreamingBlock[] | undefined {
  let previous = "";
  let context = "";
  let signature = "";
  let offset = 0;
  let completed: StreamingBlock[] = [];

  return function split({ source, initialSyntax, healTail = false }) {
    const incremental = context !== "" && source.startsWith(previous);
    const probe = incremental ? context + source.slice(offset) : source;
    const syntax = initialSyntax ?? processor.parse(probe);
    const allDefinitions = syntax.children.filter(
      (node): node is Definition => node.type === "definition"
    );
    let definitionCount = 0;
    let hasFootnotes = false;
    visit(syntax, (node) => {
      if (node.type === "definition") definitionCount++;
      if (node.type === "footnoteDefinition" || node.type === "footnoteReference")
        hasFootnotes = true;
    });
    if (hasFootnotes || allDefinitions.length === 0 || definitionCount !== allDefinitions.length) {
      context = "";
      previous = "";
      completed = [];
      offset = 0;
      return undefined;
    }
    const seen = new Set<string>();
    const definitions = allDefinitions.filter((node) => {
      if (seen.has(node.identifier)) return false;
      seen.add(node.identifier);
      return true;
    });
    const definitionSource = `${definitions
      .map((node) => {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined)
          throw new Error("Parsed definition has no source range");
        return probe.slice(start, end);
      })
      .join("\n\n")}\n\n`;
    const nextSignature = JSON.stringify(
      definitions.map(({ identifier, url, title }) => ({ identifier, url, title }))
    );
    if (incremental && signature !== nextSignature) {
      context = "";
      return split({ source, healTail });
    }
    const nodes = syntax.children.filter((node) => node.type !== "definition");
    const last = nodes.at(-1);
    const tailStart = last?.position?.start.offset;
    if (last === undefined || tailStart === undefined) {
      context = "";
      return undefined;
    }
    const blocks: StreamingBlock[] = nodes.map((node) => {
      const start = node.position?.start.offset ?? 0;
      const end = node.position?.end.offset ?? start;
      return {
        content: probe,
        syntax: { type: "root" as const, children: [...definitions, node] },
        cacheKey: `${nextSignature}\u0000${start}:${end}\u0000${probe.slice(start, end)}`
      };
    });
    if (healTail && !/\n[ \t]*\n[ \t]*$/.test(probe)) {
      const healFrom = findHealFrom(last, probe.trimEnd().length);
      if (healFrom !== undefined) {
        const healed = probe.slice(0, healFrom) + healStreamingTail(probe.slice(healFrom));
        if (healed !== probe) {
          const tail = definitionSource + healed.slice(tailStart);
          blocks[blocks.length - 1] = {
            content: tail,
            syntax: processor.parse(tail),
            cacheKey: `${nextSignature}\u0000${tail}`
          };
        }
      }
    }
    if (!incremental) completed = [];
    completed = [...completed, ...blocks.slice(0, -1)];
    offset = incremental ? offset + tailStart - context.length : tailStart;
    context = definitionSource;
    signature = nextSignature;
    previous = source;
    return [...completed, ...blocks.slice(-1)];
  };
}

function healStreamingTail(source: string): string {
  const scan = scanTail(source);
  if (scan.open) return source;
  const healed =
    source.slice(0, scan.spanEnd) +
    source.slice(scan.spanEnd).replace(OPEN_IMAGE, "").replace(OPEN_LINK, "$1");
  const { doubles, singles } = scanTail(healed);
  const closers = `${doubles % 2 === 1 ? "**" : ""}${singles % 2 === 1 ? "*" : ""}`;
  return closers === "" ? healed : healed.replace(TRAILING_SPACE, `${closers}$&`);
}

function scanTail(source: string): TailScan {
  let fence: MarkdownFence | undefined;
  let displayMath = false;
  let start = 0;
  let cursor = 0;

  while (cursor <= source.length) {
    const newline = source.indexOf("\n", cursor);
    const lineEnd = newline < 0 ? source.length : newline;
    const line = source.slice(cursor, lineEnd);
    const previousFence = fence;
    fence = advanceMarkdownFence(line, fence);

    if (previousFence || fence) {
      if (fence === undefined) start = lineEnd + 1;
    } else if (!fence && line.trim() === MARKDOWN_MARK.displayMath) {
      displayMath = !displayMath;
      if (!displayMath) start = lineEnd + 1;
    }

    if (newline < 0) break;
    cursor = newline + 1;
  }

  if (fence !== undefined || displayMath) return OPEN_TAIL;
  return scanInline(source, start);
}

function scanInline(source: string, start: number): TailScan {
  let index = start;
  let spanEnd = start;
  let doubles = 0;
  let singles = 0;

  while (index < source.length) {
    const char = source[index];
    if (char === MARKDOWN_MARK.escape) {
      index += 2;
      continue;
    }
    if (char === MARKDOWN_MARK.backtick) {
      const ticks = runLength(source, index, MARKDOWN_MARK.backtick);
      const close = closingRun(source, index + ticks, ticks);
      if (close < 0) return OPEN_TAIL;
      index = close;
      spanEnd = close;
      continue;
    }
    if (char === MARKDOWN_MARK.star) {
      const run = runLength(source, index, MARKDOWN_MARK.star);
      if (!isSpace(source[index - 1]) || !isSpace(source[index + run])) {
        doubles += Math.floor(run / 2);
        singles += run % 2;
      }
      index += run;
      continue;
    }
    index += 1;
  }

  return { open: false, spanEnd, doubles, singles };
}

function runLength(source: string, from: number, char: MarkdownMark): number {
  let end = from;
  while (source[end] === char) end += 1;
  return end - from;
}

function closingRun(source: string, from: number, length: number): number {
  let index = from;
  while (index < source.length) {
    if (source[index] !== MARKDOWN_MARK.backtick) {
      index += 1;
      continue;
    }
    const run = runLength(source, index, MARKDOWN_MARK.backtick);
    if (run === length) return index + run;
    index += run;
  }
  return -1;
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

const StreamingText = memo(function StreamingText({
  children,
  active,
  components,
  sourceLength
}: {
  readonly children: ReactNode;
  readonly active: boolean;
  readonly components: Components;
  readonly sourceLength: number;
}) {
  const reveal = useMemo(() => createReveal(components), [components]);
  const animate = active && sourceLength <= MAX_BLOCK;
  return useMemo(() => reveal(children, animate), [children, animate, reveal]);
});

function createReveal(components: Components) {
  const prose = new Set<unknown>([Fragment, ...PROSE_TAGS]);
  for (const [tag, component] of Object.entries(components)) {
    if (PROSE_TAGS.has(tag)) prose.add(component);
  }
  let previous: string | undefined;
  let arrivals: Arrival[] = [];

  function visitNodes(node: ReactNode, text: (value: string) => ReactNode): ReactNode {
    if (typeof node === "string") return text(node);
    if (Array.isArray(node)) {
      const children = node.map((child: ReactNode) => visitNodes(child, text));
      return children.some((child, index) => child !== node[index]) ? children : node;
    }
    if (!isValidElement<{ children?: ReactNode }>(node) || !prose.has(node.type)) return node;
    const children = visitNodes(node.props.children, text);
    return children === node.props.children ? node : cloneElement(node, undefined, children);
  }

  return (view: ReactNode, active: boolean): ReactNode => {
    if (!active) {
      previous = undefined;
      arrivals = [];
      return view;
    }
    const pieces: string[] = [];
    void visitNodes(view, (value) => {
      pieces.push(value);
      return value;
    });
    const text = pieces.join("");
    const now = performance.now();
    if (
      previous === undefined ||
      !text.startsWith(previous) ||
      text.length - previous.length > MAX_DELTA
    ) {
      previous = text;
      arrivals = [];
      return view;
    }
    arrivals = arrivals.filter(
      (arrival) => now - arrival.at < DURATION_MS && arrival.start >= text.length - MAX_DELTA
    );
    for (const match of text.slice(previous.length).matchAll(/\S+/g)) {
      const start = previous.length + match.index;
      if (match.index === 0 && /\S$/.test(previous)) {
        const last = arrivals.at(-1);
        if (last?.end === previous.length)
          arrivals[arrivals.length - 1] = { ...last, end: start + match[0].length };
        continue;
      }
      arrivals.push({ start, end: start + match[0].length, at: now });
    }
    arrivals = arrivals.slice(-MAX_WORDS);
    previous = text;
    if (arrivals.length === 0) return view;

    let offset = 0;
    let remainingWords = MAX_WORDS;
    return visitNodes(view, (value) => {
      const start = offset;
      offset += value.length;
      const words = arrivals
        .filter((arrival) => arrival.end > start && arrival.start < offset)
        .slice(0, remainingWords);
      remainingWords -= words.length;
      if (words.length === 0) return value;
      const parts: ReactNode[] = [];
      let cursor = 0;
      for (const word of words) {
        const from = Math.max(0, word.start - start);
        const to = Math.min(value.length, word.end - start);
        parts.push(value.slice(cursor, from));
        parts.push(
          <StreamingWord key={word.start} at={word.at}>
            {value.slice(from, to)}
          </StreamingWord>
        );
        cursor = to;
      }
      parts.push(value.slice(cursor));
      return parts;
    });
  };
}

function StreamingWord({ at, children }: { readonly at: number; readonly children: string }) {
  const [delay] = useState(() => Math.min(0, at - performance.now()));
  return (
    <span
      className="[animation:streaming-word-in_var(--motion-sheet)_var(--smooth-out)] motion-reduce:animate-none"
      style={{ animationDelay: `${delay}ms` }}
    >
      {children}
    </span>
  );
}
