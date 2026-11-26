import type { ReactNode } from "react";
import "./dated-entries.css";

export function DatedEntries({
  label,
  entries
}: {
  readonly label: string;
  readonly entries: readonly {
    readonly id: string;
    readonly at: string;
    readonly verb?: string | null;
    readonly content: ReactNode;
  }[];
}): React.JSX.Element {
  return (
    <ol className="task-peek__history" aria-label={label}>
      {entries.map((entry) => (
        <li key={entry.id}>
          <time dateTime={entry.at} title={new Date(entry.at).toLocaleString()}>
            {new Date(entry.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </time>
          <div className="task-peek__entry">
            {entry.verb && <span className="task-peek__verb mr-1.5">{entry.verb}</span>}
            {entry.content}
          </div>
        </li>
      ))}
    </ol>
  );
}
