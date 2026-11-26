import { useMemo, type ReactNode, type SyntheticEvent } from "react";
import clsx from "clsx";
import { ProseLink } from "@/components/ui/Markdown";
import { parseInline, truncateInline, type InlineNode } from "@/lib/markdown/inlineMarkup";

export function InlineMarkup({
  text,
  max,
  className
}: {
  text: string;
  max?: number | undefined;
  className?: string | undefined;
}): React.JSX.Element {
  const nodes = useMemo(() => {
    const parsed = parseInline(text);
    return max === undefined ? parsed : truncateInline(parsed, max);
  }, [text, max]);
  return <span className={clsx("inline-markup", className)}>{renderNodes(nodes)}</span>;
}

function renderNodes(nodes: readonly InlineNode[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "code":
        return <code key={index}>{node.text}</code>;
      case "strong":
        return <strong key={index}>{renderNodes(node.children)}</strong>;
      case "em":
        return <em key={index}>{renderNodes(node.children)}</em>;
      case "link":
        return (
          <span key={index} className="inline-markup__link" onClick={keepOwnClick}>
            <ProseLink href={node.href}>{renderNodes(node.children)}</ProseLink>
          </span>
        );
    }
  });
}

function keepOwnClick(event: SyntheticEvent) {
  event.stopPropagation();
}
