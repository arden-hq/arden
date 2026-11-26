import { useMemo, type ReactNode, type SyntheticEvent } from "react";
import clsx from "clsx";
import { ProseLink } from "@/components/ui/Markdown";
import {
  parseInline,
  truncateInline,
  type InlineNode,
  INLINE_NODE_KIND
} from "@/lib/markdown/inlineMarkup";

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
      case INLINE_NODE_KIND.text:
        return node.text;
      case INLINE_NODE_KIND.code:
        return <code key={index}>{node.text}</code>;
      case INLINE_NODE_KIND.strong:
        return <strong key={index}>{renderNodes(node.children)}</strong>;
      case INLINE_NODE_KIND.em:
        return <em key={index}>{renderNodes(node.children)}</em>;
      case INLINE_NODE_KIND.link:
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
