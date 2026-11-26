import type { ReactElement } from "react";
import "./redacted-text.css";

const REDACTION = /(\[removed(?: \d+ (?:chars|items))?\]|\[email\])/;

export function RedactedText({ text }: { text: string }): ReactElement {
  return (
    <div>
      {text.split(REDACTION).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="redacted-text">
            {part.slice(1, -1)}
          </span>
        ) : (
          part
        )
      )}
    </div>
  );
}
