import type { ReactNode } from "react";

export function HistoryList({
  entries
}: {
  entries: readonly { id: string; at: string; verb?: string | null; content: ReactNode }[];
}): React.JSX.Element {
  return (
    <ol className="task-peek__history" aria-label="Task history">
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
