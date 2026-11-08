import { memo, useEffect, useRef, useState } from "react";
import clsx from "clsx";

export type CodeHighlighter = (code: string, language: string) => string | null;

const HIGHLIGHT_INTERVAL_MS = 120;

interface Snapshot {
  readonly code: string;
  readonly html: string;
}

export const StreamingCode = memo(function StreamingCode({
  className,
  code,
  highlight,
  language
}: {
  readonly className: string;
  readonly code: string;
  readonly highlight: CodeHighlighter | null;
  readonly language: string;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const startedAt = useRef(0);

  useEffect(() => {
    if (!highlight) return;
    const wait = Math.max(0, HIGHLIGHT_INTERVAL_MS - (Date.now() - startedAt.current));
    const timer = setTimeout(() => {
      startedAt.current = Date.now();
      const html = highlight(code, language);
      if (html !== null) setSnapshot({ code, html });
    }, wait);
    return () => clearTimeout(timer);
  }, [code, highlight, language]);

  const prefix = snapshot !== null && code.startsWith(snapshot.code) ? snapshot : null;
  if (prefix === null) return <code className={className}>{code}</code>;
  return (
    <code className={clsx(className, "hljs")}>
      <span dangerouslySetInnerHTML={{ __html: prefix.html }} />
      {code.slice(prefix.code.length)}
    </code>
  );
});
