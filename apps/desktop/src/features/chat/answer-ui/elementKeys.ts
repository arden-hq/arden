import { createElement, Fragment } from "react";
import type { ComponentRenderProps } from "@openuidev/react-lang";

type RenderNode = ComponentRenderProps["renderNode"];

export function elementKeys(items: readonly unknown[]): readonly string[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const name = statementName(item) ?? `#${index}`;
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return `${name}:${count}`;
  });
}

export function keyedRenderNode(renderNode: RenderNode): RenderNode {
  return (value) => {
    if (!Array.isArray(value)) return renderNode(value);
    const items: readonly unknown[] = value;
    const keys = elementKeys(items);
    return items.map((item, index) =>
      createElement(Fragment, { key: keys[index] }, renderNode(item))
    );
  };
}

function statementName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const statementId: unknown = Reflect.get(value, "statementId");
  return typeof statementId === "string" ? statementId : undefined;
}
