import "@/components/ui/work-rows.css";
import { useCopy } from "@/hooks/useCopy";
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  use,
  useCallback,
  useMemo,
  useState,
  type ReactNode
} from "react";
import clsx from "clsx";
import { Maximize2 } from "@/components/icons";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { CopyGlyph } from "@/components/ui/CopyGlyph";
import { ExpandSheet, HoverActions } from "@/components/ui/ExpandSheet";
import { Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { TableSortButton } from "@/components/ui/TableSortButton";
import { extractText } from "@/lib/markdown/nodeText";
import { isLongCell, isWholeToken } from "@/lib/table/longCell";
import { tableCsv, tableMarkdown, type TableText } from "@/lib/markdown/tableText";
import { ICON } from "@/lib/theme/icons";

const WideTableContext = createContext(false);

export function TableCell({
  children,
  ...rest
}: React.TdHTMLAttributes<HTMLTableCellElement>): React.JSX.Element {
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
          "md-table__cell-text max-w-96 break-words data-[long]:min-w-56",
          wide && "block max-w-68 truncate"
        )}
        data-long={isLongCell(text) ? "" : undefined}
      >
        {children}
      </div>
    </td>
  );
}

const tableSort = new Map<string, TableSort>();

type TableSort = { readonly index: number; readonly ascending: boolean };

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

export function SortableTable({
  children,
  inSheet = false
}: {
  children?: ReactNode;
  inSheet?: boolean;
}): React.JSX.Element {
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
          "md-table relative min-w-0 max-w-full has-[.table-sort]:[--hang-start:var(--space-1)] [&_table]:table [&_table]:max-w-full [&_table]:overflow-visible [&_table]:border-separate [&_table]:border-spacing-0 [&_thead_th]:py-[0.65em] [&_thead_th]:px-[1em] [&_thead_th:has(.table-sort)]:px-[calc(1em-var(--space-1))] [&_:is(tbody,tfoot)_:is(td,th)]:py-[0.75em] [&_:is(tbody,tfoot)_:is(td,th)]:px-[1em] [&_:is(tbody,tfoot)_:is(td,th)]:align-top [&_th:first-child]:ps-0 [&_td:first-child]:ps-0 [[data-column]>&:has(.table-sort)_td:first-child]:ps-1 [&_:is(th,td)[data-whole]]:whitespace-nowrap [&_:is(th,td)[data-whole]_:is(code,kbd,samp)]:[text-wrap-mode:inherit]",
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
