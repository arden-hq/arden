import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useMemo,
  useState,
  type ReactNode
} from "react";
import type { Components } from "react-markdown";
import { MOTION } from "@/lib/motion/tokens";
import "@/components/ui/streaming-text.css";

const MAX_WORDS = 32;
const MAX_DELTA = 256;
const MAX_BLOCK = 4096;
const DURATION_MS = MOTION.sheet * 1000;
const PROSE_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "strong",
  "em",
  "del",
  "a"
]);

interface Arrival {
  readonly start: number;
  readonly end: number;
  readonly at: number;
}

export const StreamingText = memo(function StreamingText({
  children,
  active,
  components,
  sourceLength
}: {
  readonly children: ReactNode;
  readonly active: boolean;
  readonly components: Components;
  readonly sourceLength: number;
}) {
  const reveal = useMemo(() => createReveal(components), [components]);
  const animate = active && sourceLength <= MAX_BLOCK;
  return useMemo(() => reveal(children, animate), [children, animate, reveal]);
});

function createReveal(components: Components) {
  const prose = new Set<unknown>([Fragment, ...PROSE_TAGS]);
  for (const [tag, component] of Object.entries(components)) {
    if (PROSE_TAGS.has(tag)) prose.add(component);
  }
  let previous: string | undefined;
  let arrivals: Arrival[] = [];

  function visit(node: ReactNode, text: (value: string) => ReactNode): ReactNode {
    if (typeof node === "string") return text(node);
    if (Array.isArray(node)) {
      const children = node.map((child: ReactNode) => visit(child, text));
      return children.some((child, index) => child !== node[index]) ? children : node;
    }
    if (!isValidElement<{ children?: ReactNode }>(node) || !prose.has(node.type)) return node;
    const children = visit(node.props.children, text);
    return children === node.props.children ? node : cloneElement(node, undefined, children);
  }

  return (view: ReactNode, active: boolean): ReactNode => {
    if (!active) {
      previous = undefined;
      arrivals = [];
      return view;
    }
    const pieces: string[] = [];
    void visit(view, (value) => {
      pieces.push(value);
      return value;
    });
    const text = pieces.join("");
    const now = performance.now();
    if (
      previous === undefined ||
      !text.startsWith(previous) ||
      text.length - previous.length > MAX_DELTA
    ) {
      previous = text;
      arrivals = [];
      return view;
    }
    arrivals = arrivals.filter(
      (arrival) => now - arrival.at < DURATION_MS && arrival.start >= text.length - MAX_DELTA
    );
    for (const match of text.slice(previous.length).matchAll(/\S+/g)) {
      const start = previous.length + match.index;
      if (match.index === 0 && /\S$/.test(previous)) {
        const last = arrivals.at(-1);
        if (last?.end === previous.length)
          arrivals[arrivals.length - 1] = { ...last, end: start + match[0].length };
        continue;
      }
      arrivals.push({ start, end: start + match[0].length, at: now });
    }
    arrivals = arrivals.slice(-MAX_WORDS);
    previous = text;
    if (arrivals.length === 0) return view;

    let offset = 0;
    let remainingWords = MAX_WORDS;
    return visit(view, (value) => {
      const start = offset;
      offset += value.length;
      const words = arrivals
        .filter((arrival) => arrival.end > start && arrival.start < offset)
        .slice(0, remainingWords);
      remainingWords -= words.length;
      if (words.length === 0) return value;
      const parts: ReactNode[] = [];
      let cursor = 0;
      for (const word of words) {
        const from = Math.max(0, word.start - start);
        const to = Math.min(value.length, word.end - start);
        parts.push(value.slice(cursor, from));
        parts.push(
          <StreamingWord key={word.start} at={word.at}>
            {value.slice(from, to)}
          </StreamingWord>
        );
        cursor = to;
      }
      parts.push(value.slice(cursor));
      return parts;
    });
  };
}

function StreamingWord({ at, children }: { readonly at: number; readonly children: string }) {
  const [delay] = useState(() => Math.min(0, at - performance.now()));
  return (
    <span className="streaming-word" style={{ animationDelay: `${delay}ms` }}>
      {children}
    </span>
  );
}
