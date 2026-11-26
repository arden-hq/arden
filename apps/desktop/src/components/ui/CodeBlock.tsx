import { Children, isValidElement, use, useCallback, useState, type ReactNode } from "react";
import "@/components/layout/content-layout.css";
import { fadeEdges } from "@/components/ui/scrollFade";
import { HoverActions } from "@/components/ui/ExpandSheet";
import { CopyButton } from "@/components/ui/CopyButton";
import { StreamingCode } from "@/components/ui/StreamingCode";
import { FenceTail, settledFence, streamingFence } from "@/components/ui/markdownFences";
import { useCodeHighlighter } from "@/hooks/useCodeHighlighter";
import { extractText } from "@/lib/markdown/nodeText";
import { fencesClosed } from "@/lib/markdown/markdownFence";
import { useIntersectionObserver } from "@/lib/react/observeLayout";
import { useMirror } from "@/lib/react/useMirror";
import { CSS_OVERFLOW } from "@/lib/dom/cssValues";

const NEAR_VIEWPORT_MARGIN = "600px 0px";

function firstCodeChild(children: ReactNode) {
  return Children.toArray(children).find(
    (child): child is React.ReactElement<{ className?: string; children?: ReactNode }> =>
      isValidElement<{ className?: string; children?: ReactNode }>(child)
  );
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node !== null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === CSS_OVERFLOW.auto || overflowY === CSS_OVERFLOW.scroll) return node;
  }
  return null;
}

const DRAWN = new Set<string>();
const DRAWN_LIMIT = 2000;

function contentKey(language: string, raw: string): string {
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619);
  return `${language}:${raw.length}:${hash >>> 0}`;
}

function useNearViewport(
  key: string,
  watch: boolean
): [boolean, (el: HTMLDivElement | null) => void] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [near, setNear] = useState(
    !watch || typeof IntersectionObserver === "undefined" || DRAWN.has(key)
  );
  useIntersectionObserver(
    () => [el],
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    },
    () => ({ root: el && scrollParent(el), rootMargin: NEAR_VIEWPORT_MARGIN }),
    [el],
    { enabled: !near }
  );
  useMirror(near && watch ? key : null, (drawn) => {
    if (drawn === null) return;
    DRAWN.add(drawn);
    if (DRAWN.size > DRAWN_LIMIT) {
      const oldest = DRAWN.values().next().value;
      if (oldest !== undefined) DRAWN.delete(oldest);
    }
  });
  return [near, setEl];
}

export function CodeBlock({
  children,
  streaming,
  end
}: {
  children?: ReactNode;
  streaming: boolean;
  end?: number | undefined;
}): React.ReactNode {
  const codeNode = firstCodeChild(children);
  const className = codeNode?.props.className ?? "";
  const language = className.match(/(?:^|\s)language-(\S+)/)?.[1] ?? "";
  const raw = extractText(codeNode?.props.children);
  const highlight = useCodeHighlighter();
  const [near, ref] = useNearViewport(contentKey(language, raw), !streaming);
  const tail = use(FenceTail);
  const closed = tail === undefined || fencesClosed(tail.slice(0, end ?? tail.length));
  const fence = streaming ? streamingFence(language, raw, closed) : settledFence(language, raw);
  const fade = useCallback(
    (node: HTMLPreElement | null) => (node ? fadeEdges(node, { x: true }) : undefined),
    []
  );
  if (fence) return fence;
  let code: ReactNode;
  if (streaming) {
    code = (
      <pre ref={fade} className="streaming-code">
        <StreamingCode className={className} code={raw} highlight={highlight} language={language} />
      </pre>
    );
  } else if (near) {
    code = <pre ref={fade}>{children}</pre>;
  } else {
    code = (
      <pre ref={fade}>
        <code className={className}>{raw}</code>
      </pre>
    );
  }
  return (
    <div ref={ref} className="code-block" data-language={language || undefined} data-reveal-scope>
      <HoverActions>
        <CopyButton
          text={raw}
          label="Copy code"
          size="sm"
          tone="faint"
          className="code-block-copy"
        />
      </HoverActions>
      {code}
    </div>
  );
}
