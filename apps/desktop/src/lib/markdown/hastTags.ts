import type { Root, RootContent } from "hast";
import type { ValueTable } from "@/lib/valueTable";

export const HAST_TAG = Object.freeze({
  table: "table",
  thead: "thead",
  tbody: "tbody",
  input: "input"
});

export const HAST_INPUT_TYPE = Object.freeze({ checkbox: "checkbox" });

export const HAST_NODE_TYPE: ValueTable<(Root | RootContent)["type"]> = {
  element: "element",
  text: "text",
  comment: "comment",
  mdxJsxFlowElement: "mdxJsxFlowElement",
  mdxJsxTextElement: "mdxJsxTextElement",
  raw: "raw",
  root: "root",
  doctype: "doctype"
};
