import { unified } from "unified";
import remarkParse from "remark-parse";

const parser = unified().use(remarkParse).freeze();

export function questionContext(detail: string | null): { body: string; actions: string } {
  if (detail === null) return { body: "", actions: "" };
  const actions: string[] = [];
  const body: string[] = [];
  let cursor = 0;
  for (const node of parser.parse(detail).children) {
    if (
      node.type !== "paragraph" ||
      node.children.length !== 1 ||
      node.children[0]?.type !== "link"
    )
      continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    body.push(detail.slice(cursor, start));
    actions.push(detail.slice(start, end));
    cursor = end;
  }
  body.push(detail.slice(cursor));
  return { body: body.join("").trim(), actions: actions.join("\n\n") };
}
