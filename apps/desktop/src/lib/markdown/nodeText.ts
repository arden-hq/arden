import { isValidElement, type ReactNode } from "react";

export function extractText(node: ReactNode): string {
  if (node == null || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement(node)) {
    const children = (node as React.ReactElement<{ children?: ReactNode }>).props.children;
    return extractText(children);
  }
  return "";
}
