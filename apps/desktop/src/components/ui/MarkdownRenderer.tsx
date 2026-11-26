import { ProseLink as Anchor } from "@/components/domain/ProseLink";
import { ExternalLinkFaviconContext, LinkActionContext } from "@/lib/markdown/proseLinkContext";
import { SourceList } from "@/components/domain/SourceList";
import {
  Children,
  Profiler,
  createContext,
  isValidElement,
  memo,
  use,
  useMemo,
  type ReactNode
} from "react";
import { Checkbox } from "@/components/ui/Checkbox";
import { stripCitationMarkers } from "@arden-hq/protocol/chat";
import { MarkdownContent } from "@/components/ui/MarkdownContent";
import type { PluggableList } from "unified";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { StreamingMarkdown } from "@/components/ui/StreamingMarkdown";
import { useHighlightPlugin } from "@/hooks/useCodeHighlighter";
import clsx from "clsx";
import { MemoryLink } from "@/components/domain/MemoryLink";
import { SortableTable, TableCell } from "@/components/ui/MarkdownTable";
import { ExpandableImage } from "@/components/ui/ExpandableImage";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { RemoteImage } from "@/components/domain/RemoteImage";
import { rehypeTaskIndex, TASK_INDEX_ATTR } from "@/lib/markdown/markdownTasks";
import {
  escapeWikiLinkPipes,
  remarkProvenance,
  remarkWikiLink,
  WikiLinkContext
} from "@/lib/markdown/wikilink";
import {
  markdownPerformanceEnabled,
  recordMarkdownPerformance
} from "@/lib/markdown/markdownPerformance";
import { normalizeLatexMathDelimiters } from "@/lib/markdown/markdownMath";

export { ProseLink } from "@/components/domain/ProseLink";

const REMARK_MATH: [typeof remarkMath, { singleDollarTextMath: boolean }] = [
  remarkMath,
  { singleDollarTextMath: false }
];

const TaskToggleContext = createContext<((index: number, checked: boolean) => void) | null>(null);

const MATH_TAGS = [
  "math",
  "annotation",
  "semantics",
  "mrow",
  "mi",
  "mo",
  "mn",
  "ms",
  "mtext",
  "mspace",
  "msup",
  "msub",
  "msubsup",
  "mfrac",
  "mroot",
  "msqrt",
  "mtable",
  "mtr",
  "mtd",
  "munder",
  "mover",
  "munderover",
  "menclose",
  "mphantom",
  "mpadded",
  "mfenced"
] as const;

const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), ...MATH_TAGS],
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "arden", "file"]
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ["className"]],
    span: [...(defaultSchema.attributes?.span ?? []), ["className"], "style"],
    div: [...(defaultSchema.attributes?.div ?? []), ["className"], "style"],
    a: [...(defaultSchema.attributes?.a ?? []), ["className"], ["data-wikilink"], ["data-prov"]],
    math: [["xmlns"], "display"],
    annotation: [["encoding"]],
    mi: [["mathvariant"]],
    mo: [["fence"], "lspace", "rspace", "stretchy"],
    mn: [],
    mfrac: [["linethickness"]],
    mtable: [["columnalign"], "rowspacing", "columnspacing"],
    mtd: [["columnalign"]]
  }
};

const REMARK_PLUGINS: PluggableList = [remarkGfm, REMARK_MATH, remarkWikiLink];
const REMARK_PLUGINS_PROVENANCE: PluggableList = [
  remarkGfm,
  REMARK_MATH,
  remarkWikiLink,
  remarkProvenance
];

const REHYPE_PLUGINS_STREAMING: PluggableList = [
  [rehypeKatex, { strict: false, throwOnError: false }],
  [rehypeSanitize, sanitizeSchema]
];
const REHYPE_PLUGINS: PluggableList = [
  [rehypeKatex, { strict: false, throwOnError: false }],
  [rehypeSanitize, sanitizeSchema]
];
const REHYPE_PLUGINS_TASKS: PluggableList = [...REHYPE_PLUGINS, rehypeTaskIndex];

interface PreProps {
  children?: ReactNode;
  node?: { position?: { end: { offset?: number | undefined } } | undefined } | undefined;
}

const PRE_COMPONENTS = {
  streaming: {
    pre: ({ children, node }: PreProps) => (
      <CodeBlock streaming end={node?.position?.end.offset}>
        {children}
      </CodeBlock>
    )
  },
  settled: {
    pre: ({ children }: PreProps) => <CodeBlock streaming={false}>{children}</CodeBlock>
  }
} as const;

const REHYPE_PLUGINS_STREAMING_TASKS: PluggableList = [
  ...REHYPE_PLUGINS_STREAMING,
  rehypeTaskIndex
];

const highlighted = new WeakMap<
  PluggableList,
  { readonly plugin: PluggableList[number]; readonly plugins: PluggableList }
>();

function withHighlight(settled: PluggableList, plugin: PluggableList[number]): PluggableList {
  const held = highlighted.get(settled);
  if (held?.plugin === plugin) return held.plugins;
  const plugins = [plugin, ...settled];
  highlighted.set(settled, { plugin, plugins });
  return plugins;
}

const componentSets = new Map<string, Components>();

function rememberComponents(key: string, components: Components): Components {
  componentSets.set(key, components);
  return components;
}

export const Markdown = memo(function Markdown({
  content,
  className,
  streaming = false,
  live = false,
  provenance = false,
  externalLinkFavicons = false,
  standaloneLinkActions = false,
  column = false,
  onToggleTask
}: {
  content: string;
  className?: string;
  column?: boolean;
  streaming?: boolean;
  live?: boolean;
  provenance?: boolean;
  externalLinkFavicons?: boolean;
  standaloneLinkActions?: boolean;
  onToggleTask?: (index: number, checked: boolean) => void;
}) {
  const source = useMemo(
    () => escapeWikiLinkPipes(normalizeLatexMathDelimiters(stripCitationMarkers(content))),
    [content]
  );
  const tickable = onToggleTask != null;
  const blockRenderer = streaming || live;
  const highlight = useHighlightPlugin(!blockRenderer);
  const rehypePlugins = useMemo(() => {
    if (blockRenderer) return tickable ? REHYPE_PLUGINS_STREAMING_TASKS : REHYPE_PLUGINS_STREAMING;
    const settled = tickable ? REHYPE_PLUGINS_TASKS : REHYPE_PLUGINS;
    return highlight === null ? settled : withHighlight(settled, highlight);
  }, [blockRenderer, tickable, highlight]);
  const components = useMemo(() => {
    const key = `${blockRenderer}:${tickable}:${standaloneLinkActions}`;
    return (
      componentSets.get(key) ??
      rememberComponents(key, {
        ...PRE_COMPONENTS[blockRenderer ? "streaming" : "settled"],
        a: Anchor,
        p: standaloneLinkActions ? LinkActionParagraph : ReferenceParagraph,
        code: InlineCode,
        td: TableCell,
        table: SortableTable,
        img: ProseImage,
        input: TaskCheckbox
      })
    );
  }, [blockRenderer, tickable, standaloneLinkActions]);
  const remarkPlugins = provenance ? REMARK_PLUGINS_PROVENANCE : REMARK_PLUGINS;
  const parsed = blockRenderer ? (
    <StreamingMarkdown
      components={components}
      rehypePlugins={rehypePlugins}
      remarkPlugins={remarkPlugins}
      source={source}
      healTail={streaming}
    />
  ) : (
    <MarkdownContent
      components={components}
      rehypePlugins={rehypePlugins}
      remarkPlugins={remarkPlugins}
      content={source}
    />
  );
  const markdown = (
    <ErrorBoundary
      label="markdown"
      resetKey={source}
      fallback={() => <div className="whitespace-pre-wrap break-words">{source}</div>}
    >
      {parsed}
    </ErrorBoundary>
  );
  return (
    <div
      className={clsx("md typeset typeset-notes", className)}
      data-column={column ? "" : undefined}
    >
      <ExternalLinkFaviconContext.Provider value={externalLinkFavicons && !streaming}>
        <TaskToggleContext.Provider value={onToggleTask ?? null}>
          <ImageGroup>
            {markdownPerformanceEnabled ? (
              <Profiler
                id={streaming ? "markdown-streaming" : "markdown-settled"}
                onRender={recordMarkdownPerformance(streaming, source.length)}
              >
                {markdown}
              </Profiler>
            ) : (
              markdown
            )}
          </ImageGroup>
        </TaskToggleContext.Provider>
      </ExternalLinkFaviconContext.Provider>
    </div>
  );
});

function TaskCheckbox({
  checked,
  disabled,
  className,
  type: _type,
  onChange: _onChange,
  readOnly: _readOnly,
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement>) {
  const onToggle = use(TaskToggleContext);
  const index = Number((rest as Record<string, unknown>)[TASK_INDEX_ATTR]);
  if (!onToggle)
    return (
      <Checkbox
        {...rest}
        className={className}
        checked={Boolean(checked)}
        disabled={disabled}
        readOnly
      />
    );
  return (
    <Checkbox
      {...rest}
      className={className}
      checked={Boolean(checked)}
      onChange={(next) => onToggle(index, next)}
    />
  );
}

function ReferenceParagraph({
  children,
  className,
  ...rest
}: React.HTMLAttributes<HTMLParagraphElement>) {
  const parts = Children.toArray(children).filter(
    (child) => typeof child !== "string" || child.trim() !== ""
  );
  const alone =
    parts.length === 1 &&
    isValidElement<{ href?: string }>(parts[0]) &&
    typeof parts[0].props.href === "string";
  return (
    <p {...rest} className={clsx(className, alone && "chat-reference-line")}>
      {children}
    </p>
  );
}

function LinkActionParagraph({ children, ...rest }: React.HTMLAttributes<HTMLParagraphElement>) {
  const parts = Children.toArray(children);
  const action = parts.length === 1 && isValidElement(parts[0]) && parts[0].type === Anchor;
  return (
    <p {...rest}>
      <LinkActionContext.Provider value={action}>{children}</LinkActionContext.Provider>
    </p>
  );
}

function InlineCode({ className, children, ...rest }: React.HTMLAttributes<HTMLElement>) {
  const wiki = use(WikiLinkContext);
  const text = typeof children === "string" ? children : null;
  const isInline = !className || (!className.includes("language-") && !className.includes("hljs"));
  if (wiki && isInline && text && (wiki.existsInline ?? wiki.exists)(text.trim())) {
    const target = text.trim();
    return (
      <MemoryLink
        path={target}
        href="#wikilink"
        onOpen={() => (wiki.onNavigateInline ?? wiki.onNavigate)(target)}
      >
        {children}
      </MemoryLink>
    );
  }
  return (
    <code className={className} {...rest}>
      {children}
    </code>
  );
}

function ProseImage({ src, alt }: React.ImgHTMLAttributes<HTMLImageElement>) {
  if (typeof src !== "string" || src === "") return null;
  if (/^https:/i.test(src)) return <RemoteImage src={src} alt={alt ?? ""} />;
  return <ExpandableImage src={src} alt={alt ?? ""} />;
}

export function SourceReferences({
  references
}: {
  references: readonly (string | import("@arden-hq/protocol/source-titles").SourceMetadataInput)[];
}): React.JSX.Element {
  return <SourceList sources={references} />;
}
