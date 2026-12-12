import { ProseLink as Anchor } from "@/components/domain/ProseLink";
import { ExternalLinkFaviconContext, LinkActionContext } from "@/lib/markdown/proseLinkContext";
import { SourceList } from "@/components/domain/SourceList";
import {
  Children,
  Profiler,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  use,
  useCallback,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { Checkbox } from "@/components/ui/Checkbox";
import { stripBubbleBreaks, stripCitationMarkers } from "@arden-hq/protocol/chat";
import { StreamingMarkdown, MarkdownContent } from "@/components/ui/StreamingMarkdown";
import type { PluggableList } from "unified";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { useHighlightPlugin } from "@/hooks/useCodeHighlighter";
import { useCopy } from "@/hooks/useCopy";
import clsx from "clsx";
import { Maximize2 } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { CopyGlyph } from "@/components/ui/CopyGlyph";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ExpandSheet, HoverActions } from "@/components/ui/ExpandSheet";
import { TableSortButton } from "@/components/ui/TableSortButton";
import { MemoryLink } from "@/components/domain/MemoryLink";
import { ExpandableImage } from "@/components/ui/ExpandableImage";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { RemoteImage } from "@/components/domain/RemoteImage";
import { rehypeTaskIndex, TASK_INDEX_ATTR } from "@/lib/markdown/markdownTasks";
import { extractText } from "@/lib/markdown/nodeText";
import { tableCsv, tableMarkdown, type TableText } from "@/lib/markdown/tableText";
import { isLongCell, isWholeToken } from "@/lib/table/longCell";
import { ICON } from "@/lib/theme/icons";
import "@/components/ui/work-rows.css";
import {
  escapeWikiLinkPipes,
  remarkArdenLink,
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

const REMARK_PLUGINS: PluggableList = [remarkGfm, REMARK_MATH, remarkWikiLink, remarkArdenLink];
const REMARK_PLUGINS_PROVENANCE: PluggableList = [
  remarkGfm,
  REMARK_MATH,
  remarkWikiLink,
  remarkArdenLink,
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
  animateWords = true,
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
  animateWords?: boolean;
  live?: boolean;
  provenance?: boolean;
  externalLinkFavicons?: boolean;
  standaloneLinkActions?: boolean;
  onToggleTask?: (index: number, checked: boolean) => void;
}) {
  const source = useMemo(
    () =>
      escapeWikiLinkPipes(
        normalizeLatexMathDelimiters(stripBubbleBreaks(stripCitationMarkers(content)))
      ),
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
      animateWords={animateWords}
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

const WideTableContext = createContext(false);

function TableCell({ children, ...rest }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  const text = extractText(children).trim();
  const wide = use(WideTableContext);
  return (
    <td
      {...rest}
      title={wide && text.length > 0 ? text : undefined}
      data-whole={isWholeToken(text) ? "" : undefined}
    >
      <div
        className={clsx(
          "md-table__cell-text break-words data-[long]:min-w-56",
          wide ? "block max-w-68 truncate" : "max-w-96"
        )}
        data-long={isLongCell(text) ? "" : undefined}
      >
        {children}
      </div>
    </td>
  );
}

type TableSort = { readonly index: number; readonly ascending: boolean };
const tableSort = new Map<string, TableSort>();

const ariaSort = (
  current: TableSort | undefined,
  index: number
): "ascending" | "descending" | "none" => {
  if (current?.index !== index) return "none";
  return current.ascending ? "ascending" : "descending";
};

const sortKey = (rows: readonly string[][]): string =>
  rows.map((row) => row.join("\u0001")).join("\u0002");

const compareCells = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function SortableTable({ children, inSheet = false }: { children?: ReactNode; inSheet?: boolean }) {
  const [picked, setPicked] = useState<{ readonly key: string; readonly sort: TableSort }>();
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [copied, copy] = useCopy();
  const [open, setOpen] = useState(false);
  const scroller = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    const revealRows = () => {
      if (node.scrollHeight - node.scrollTop - node.clientHeight <= 120) setOpen(true);
    };
    const observer = new ResizeObserver(revealRows);
    observer.observe(node);
    node.addEventListener("scroll", revealRows, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", revealRows);
    };
  }, []);
  const parsed = useMemo(() => readTable(children), [children]);
  if (parsed === null) {
    return (
      <table className="table max-w-full overflow-visible border-separate border-spacing-0 [&_thead_th]:py-[0.65em] [&_thead_th]:px-[1em] [&_:is(tbody,tfoot)_:is(td,th)]:py-[0.75em] [&_:is(tbody,tfoot)_:is(td,th)]:px-[1em] [&_:is(tbody,tfoot)_:is(td,th)]:align-top [&_th:first-child]:ps-0 [&_td:first-child]:ps-0">
        {children}
      </table>
    );
  }
  const { head, body, bodyNode } = parsed;
  const wide = !inSheet && head.length > 5;
  const key = sortKey(body.cells);
  const current = picked?.key === key ? picked.sort : tableSort.get(key);
  const sortable = body.rows.length > 1;
  const order =
    current === undefined
      ? body.rows.map((_, index) => index)
      : body.rows
          .map((_, index) => index)
          .sort((left, right) => {
            const value = compareCells(
              body.cells[left]?.[current.index] ?? "",
              body.cells[right]?.[current.index] ?? ""
            );
            return current.ascending ? value : -value;
          });
  const onSort = (index: number) => {
    const next = current !== undefined && current.index === index && current.ascending;
    const sort = { index, ascending: !next };
    tableSort.set(key, sort);
    setPicked({ key, sort });
  };
  const WINDOW = 20;
  const tall = !inSheet && body.rows.length > WINDOW;
  const windowed = tall && !open;
  const visible = windowed ? order.slice(0, WINDOW) : order;
  const copyAs = async (format: (table: TableText) => string) => {
    const text = format({
      head: head.map((label) => extractText(label).trim()),
      rows: order.map((rowIndex) => body.cells[rowIndex] ?? [])
    });
    await copy(text);
  };
  return (
    <WideTableContext value={wide}>
      <div
        className={clsx(
          "md-table relative min-w-0 max-w-full has-[.table-sort]:[--hang-start:var(--space-1)] [&_table]:table [&_table]:max-w-full [&_table]:overflow-visible [&_table]:border-separate [&_table]:border-spacing-0 [&_thead_th]:py-[0.65em] [&_thead_th]:px-[1em] [&_thead_th:has(.table-sort)]:pe-[calc(1em-var(--space-1))] [&_thead_th:not(:first-child):has(.table-sort)]:ps-[calc(1em-var(--space-1))] [&_:is(tbody,tfoot)_:is(td,th)]:py-[0.75em] [&_:is(tbody,tfoot)_:is(td,th)]:px-[1em] [&_:is(tbody,tfoot)_:is(td,th)]:align-top [&_th:first-child]:ps-0 [&_td:first-child]:ps-0 [[data-column]>&:has(.table-sort)_td:first-child]:ps-1 [&_:is(th,td)[data-whole]]:whitespace-nowrap [&_:is(th,td)[data-whole]_:is(code,kbd,samp)]:[text-wrap-mode:inherit]",
          wide &&
            "md-table--wide [&_:is(th,td)]:whitespace-nowrap [&_:is(code,kbd,samp)]:[text-wrap-mode:inherit]",
          tall && "md-table--tall"
        )}
        data-reveal-scope
      >
        <HoverActions pinned={menu !== null}>
          <Button
            iconOnly
            size="xs"
            shape="circle"
            title={copied ? "Copied" : "Copy table"}
            tooltipDisabled={menu !== null}
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => setMenu(menuUnder(event, "start"))}
          >
            <CopyGlyph copied={copied} size={ICON.SM} />
          </Button>
          {!inSheet && (
            <Button
              iconOnly
              size="xs"
              shape="circle"
              title="Expand table"
              onClick={() => setExpanded(true)}
            >
              <Maximize2 />
            </Button>
          )}
        </HoverActions>
        <ContextMenu
          state={menu}
          onClose={() => setMenu(null)}
          ariaLabel="Copy table"
          entries={[
            {
              id: "copy-markdown",
              label: "Copy as Markdown",
              run: () => void copyAs(tableMarkdown)
            },
            { id: "copy-csv", label: "Copy as CSV", run: () => void copyAs(tableCsv) }
          ]}
        />
        {!inSheet && (
          <ExpandSheet open={expanded} onClose={() => setExpanded(false)} title="Table">
            <div className="md typeset" data-column="sheet">
              <SortableTable inSheet>{children}</SortableTable>
            </div>
          </ExpandSheet>
        )}
        <EdgeScroll
          className={clsx(
            "min-w-0 max-w-full overscroll-x-contain [&>table]:w-max [&>table]:min-w-full [&>table]:my-0",
            tall && "max-h-76 overflow-y-auto"
          )}
          horizontal
          ref={scroller}
        >
          <table>
            <thead>
              <tr>
                {head.map((label, index) => (
                  <th
                    key={index}
                    className={tall ? "scroll-head" : undefined}
                    title={wide ? extractText(label).trim() || undefined : undefined}
                    data-whole={isWholeToken(extractText(label).trim()) ? "" : undefined}
                    {...(sortable ? { "aria-sort": ariaSort(current, index) } : null)}
                  >
                    <div className={clsx("md-table__cell-text", wide && "block max-w-68 truncate")}>
                      {sortable ? (
                        <TableSortButton onSort={() => onSort(index)}>{label}</TableSortButton>
                      ) : (
                        label
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            {cloneElement(
              bodyNode,
              {},
              visible.map((rowIndex) => body.rows[rowIndex])
            )}
          </table>
        </EdgeScroll>
        {tall && (
          <div className="md-table__foot flex items-center">
            {windowed ? `${WINDOW} of ${body.rows.length}` : `${body.rows.length} rows`}
          </div>
        )}
      </div>
    </WideTableContext>
  );
}

function readTable(children: ReactNode): {
  readonly head: readonly ReactNode[];
  readonly body: {
    readonly rows: readonly React.ReactElement[];
    readonly cells: readonly string[][];
  };
  readonly bodyNode: React.ReactElement;
} | null {
  const sections = Children.toArray(children).filter(isValidElement) as React.ReactElement<{
    children?: ReactNode;
  }>[];
  const thead = sections.find((node) => node.type === "thead");
  const tbody = sections.find((node) => node.type === "tbody");
  if (thead === undefined || tbody === undefined || sections.length !== 2) return null;
  const headRows = Children.toArray(thead.props.children).filter(
    isValidElement
  ) as React.ReactElement<{ children?: ReactNode }>[];
  if (headRows.length !== 1 || headRows[0] === undefined) return null;
  const head = (
    Children.toArray(headRows[0].props.children).filter(isValidElement) as React.ReactElement<{
      children?: ReactNode;
    }>[]
  ).map((cell) => cell.props.children);
  const rows = Children.toArray(tbody.props.children).filter(isValidElement) as React.ReactElement<{
    children?: ReactNode;
  }>[];
  if (head.length === 0 || rows.length === 0) return null;
  const cells = rows.map((row) =>
    (
      Children.toArray(row.props.children).filter(isValidElement) as React.ReactElement<{
        children?: ReactNode;
      }>[]
    ).map((cell) => extractText(cell.props.children).trim())
  );
  return { head, body: { rows, cells }, bodyNode: tbody };
}
