import { firstLine } from "@arden-hq/std/text";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import type { Element, Root } from "hast";
import { HAST_INPUT_TYPE, HAST_TAG, HAST_NODE_TYPE } from "@/lib/markdown/hastTags";

export const TASK_INDEX_ATTR = "data-task-index";

const taskParser = unified().use(remarkParse).use(remarkGfm).freeze();

export interface MarkdownTaskItem {
  readonly index: number;
  readonly line: number;
  readonly markerOffset: number;
  readonly text: string;
  readonly done: boolean;
}

export function markdownTaskItems(markdown: string): MarkdownTaskItem[] {
  const tasks: MarkdownTaskItem[] = [];
  visit(taskParser.parse(markdown), "listItem", (node) => {
    if (typeof node.checked !== "boolean") return;
    const start = node.position?.start;
    const end = node.position?.end.offset;
    if (start?.offset === undefined || end === undefined)
      throw new Error("Task item has no source position");
    const source = markdown.slice(start.offset, end);
    const marker = /\[[ xX]\]/.exec(source);
    if (!marker) throw new Error("Task item has no checkbox marker");
    tasks.push({
      index: tasks.length,
      line: start.line + (source.slice(0, marker.index).match(/\n/g)?.length ?? 0),
      markerOffset: start.offset + marker.index + 1,
      text: firstLine(source.slice(marker.index + 3)),
      done: node.checked
    });
  });
  return tasks;
}

function taskItemText(node: Element): string {
  let out = "";
  for (const child of node.children) {
    if (child.type === HAST_NODE_TYPE.text) out += child.value;
    else if (child.type === HAST_NODE_TYPE.element) {
      if (child.tagName === HAST_TAG.input) continue;
      out += taskItemText(child);
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

export function rehypeTaskIndex(): (tree: Root) => void {
  return (tree: Root) => {
    let index = 0;
    visit(tree, "element", (node: Element, _i, parent) => {
      if (node.tagName !== HAST_TAG.input || node.properties.type !== HAST_INPUT_TYPE.checkbox)
        return;
      node.properties[TASK_INDEX_ATTR] = index;
      const label = parent?.type === HAST_NODE_TYPE.element ? taskItemText(parent) : "";
      if (label) node.properties.ariaLabel = label;
      index += 1;
    });
  };
}

export function toggleTaskItem(markdown: string, index: number, checked: boolean): string {
  const task = markdownTaskItems(markdown)[index];
  if (!task) return markdown;
  return (
    markdown.slice(0, task.markerOffset) +
    (checked ? "x" : " ") +
    markdown.slice(task.markerOffset + 1)
  );
}
