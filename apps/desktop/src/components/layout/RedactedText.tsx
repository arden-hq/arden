import type { ReactElement } from "react";

const REDACTION = /(\[removed(?: \d+ (?:chars|items))?\]|\[email\])/;

export function RedactedText({ text }: { text: string }): ReactElement {
  return (
    <div>
      {text.split(REDACTION).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="px-1 rounded-mark bg-[var(--panel-strong)] text-muted">
            {part.slice(1, -1)}
          </span>
        ) : (
          part
        )
      )}
    </div>
  );
}
