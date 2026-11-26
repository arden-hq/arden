import "@/components/layout/table-layout.css";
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
import { ChevronRight, Maximize2 } from "@/components/icons";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { CopyGlyph } from "@/components/ui/CopyGlyph";
import { ExpandSheet, HoverActions } from "@/components/ui/ExpandSheet";
import { Button } from "@/components/ui/Button";
import { fadeEdges } from "@/components/ui/scrollFade";
import { useLatest } from "@/lib/react/useLatest";
import { extractText } from "@/lib/markdown/nodeText";
import { isLongCell, isWholeToken } from "@/lib/table/longCell";
import { tableCsv, tableMarkdown, type TableText } from "@/lib/markdown/tableText";
import { ICON } from "@/lib/theme/icons";
import { HAST_TAG } from "@/lib/markdown/hastTags";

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
      <div className="md-table__cell-text" data-long={isLongCell(text) ? "" : undefined}>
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
  const fade = useTableScrollFade(() => setOpen(true));
  const parsed = useMemo(() => readTable(children), [children]);
  if (parsed === null) return <table>{children}</table>;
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
        className={clsx("md-table relative", wide && "md-table--wide", tall && "md-table--tall")}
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
        <div className="md-table__scroll" ref={fade}>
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
                    <div className="md-table__cell-text">
                      {sortable ? (
                        <button
                          type="button"
                          className="md-table__sort"
                          onClick={() => onSort(index)}
                        >
                          {label}
                          <ChevronRight className="md-table__caret" size={ICON.XS} aria-hidden />
                        </button>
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
        </div>
        {tall && (
          <div className="md-table__foot">
            {windowed ? `${WINDOW} of ${body.rows.length}` : `${body.rows.length} rows`}
          </div>
        )}
      </div>
    </WideTableContext>
  );
}

function useTableScrollFade(onNearEnd?: () => void) {
  const near = useLatest(onNearEnd);
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const stopFade = fadeEdges(node, { x: true });
      const check = () => {
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 120) near.current?.();
      };
      const observer = new ResizeObserver(check);
      observer.observe(node);
      node.addEventListener("scroll", check, { passive: true });
      return () => {
        stopFade();
        observer.disconnect();
        node.removeEventListener("scroll", check);
      };
    },
    [near]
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
  const thead = sections.find((node) => node.type === HAST_TAG.thead);
  const tbody = sections.find((node) => node.type === HAST_TAG.tbody);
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
