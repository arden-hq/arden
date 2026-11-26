import { memo, useState } from "react";
import { useThrottledRun } from "@/lib/react/useTimeout";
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

  useThrottledRun(
    () => {
      const html = highlight?.(code, language) ?? null;
      if (html !== null) setSnapshot({ code, html });
    },
    highlight ? HIGHLIGHT_INTERVAL_MS : null,
    [code, highlight, language]
  );

  const prefix = snapshot !== null && code.startsWith(snapshot.code) ? snapshot : null;
  if (prefix === null) return <code className={className}>{code}</code>;
  return (
    <code className={clsx(className, "hljs")}>
      <span dangerouslySetInnerHTML={{ __html: prefix.html }} />
      {code.slice(prefix.code.length)}
    </code>
  );
});
