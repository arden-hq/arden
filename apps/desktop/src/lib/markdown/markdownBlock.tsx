import { cloneElement, isValidElement, type ReactNode } from "react";
import type { Element, Root } from "hast";
import type { Root as MarkdownRoot } from "mdast";
import type { MarkdownProcessor } from "@/lib/markdown/markdownProcessor";
import { ROOT_CONTENT_TYPE } from "@/lib/protocolValues/misc";
import { HAST_TAG, HAST_NODE_TYPE } from "@/lib/markdown/hastTags";

interface TableRow {
  readonly source: string;
  readonly view: ReactNode;
}
interface TableBlock {
  readonly header: string;
  readonly table: Element;
  readonly head: ReactNode;
  readonly body: Element;
  readonly rows: readonly TableRow[];
}

const elements = (node: Root | Element): Element[] =>
  node.children.flatMap((child) => (child.type === HAST_NODE_TYPE.element ? [child] : []));

export function createMarkdownBlock(
  processor: MarkdownProcessor
): (source: string, syntax?: MarkdownRoot, cacheKey?: string) => ReactNode {
  let table: TableBlock | undefined;
  const rowView = (row: Element, index: number): ReactNode => {
    const view = processor.render(row);
    return isValidElement(view) ? cloneElement(view, { key: `${row.tagName}-${index}` }) : view;
  };
  const tableView = (block: TableBlock): ReactNode => (
    <>
      {processor.shell(block.table, [
        block.head,
        processor.shell(
          block.body,
          block.rows.map((row) => row.view)
        )
      ])}
    </>
  );

  const parse = (source: string, preparsed?: MarkdownRoot, cacheKey?: string): ReactNode => {
    const { syntax, tree: html } = processor.process(source, { syntax: preparsed, cacheKey });
    const first = syntax.children[0];
    const headerEnd =
      first?.type === ROOT_CONTENT_TYPE.table && first.children[0]?.position
        ? source.indexOf("\n", first.children[0].position.end.offset ?? 0)
        : -1;
    const delimiterEnd = headerEnd < 0 ? -1 : source.indexOf("\n", headerEnd + 1);
    const node = elements(html)[0];
    const head = node && elements(node).find((child) => child.tagName === HAST_TAG.thead);
    const body = node && elements(node).find((child) => child.tagName === HAST_TAG.tbody);
    table = undefined;
    if (
      syntax.children.length === 1 &&
      first?.type === ROOT_CONTENT_TYPE.table &&
      node?.tagName === HAST_TAG.table &&
      head &&
      body &&
      delimiterEnd >= 0
    ) {
      const lines = bodyLines(source.slice(delimiterEnd + 1));
      const rows = elements(body);
      if (lines.length === rows.length) {
        table = {
          header: source.slice(0, delimiterEnd + 1),
          table: node,
          head: rowView(head, 0),
          body,
          rows: lines.flatMap((line, index) => {
            const row = rows[index];
            return row === undefined ? [] : [{ source: line, view: rowView(row, index) }];
          })
        };
        return tableView(table);
      }
    }
    return processor.render(html);
  };

  return (source, preparsed, cacheKey) => {
    if (!table || !source.startsWith(table.header)) return parse(source, preparsed, cacheKey);
    const lines = bodyLines(source.slice(table.header.length));
    if (lines.length === 0) return parse(source);
    const rows: TableRow[] = [];
    for (const [index, line] of lines.entries()) {
      const previous = table.rows[index];
      if (previous?.source === line) {
        rows.push(previous);
        continue;
      }
      const rowSource = table.header + line;
      const syntax = processor.parse(rowSource);
      const first = syntax.children[0];
      if (
        syntax.children.length !== 1 ||
        first?.type !== ROOT_CONTENT_TYPE.table ||
        first.children.length !== 2
      )
        return parse(source);
      const html = processor.process(rowSource, { syntax }).tree;
      const body = elements(html)
        .flatMap(elements)
        .find((node) => node.tagName === HAST_TAG.tbody);
      const row = body && elements(body)[0];
      if (!row) throw new Error("Parsed GFM row did not produce a table row");
      rows.push({ source: line, view: rowView(row, index) });
    }
    table = { ...table, rows };
    return tableView(table);
  };
}

function bodyLines(source: string): string[] {
  const lines = source.split("\n");
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  return lines;
}
