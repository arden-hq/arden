import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";

export function DatedEntries({
  label,
  entries,
  more
}: {
  readonly label: string;
  readonly entries: readonly {
    readonly id: string;
    readonly at: string;
    readonly verb?: string | null;
    readonly content: ReactNode;
  }[];
  readonly more?:
    | {
        readonly hidden: number;
        readonly onShow: () => void;
      }
    | undefined;
}): React.JSX.Element {
  return (
    <ol className="list-none p-0 my-0 grid gap-2" aria-label={label}>
      {entries.map((entry) => (
        <li
          key={entry.id}
          className="grid grid-cols-[48px_minmax(0,1fr)] gap-x-2 text-label leading-[var(--leading-reading)] text-ink-soft"
        >
          <time
            dateTime={entry.at}
            title={new Date(entry.at).toLocaleString()}
            className="text-muted tabular-nums"
          >
            {new Date(entry.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </time>
          <div className="min-w-0 [overflow-wrap:anywhere] [&_.typeset-compact]:contents [&_.typeset-compact>p]:inline [&_.typeset-compact>p]:my-0 [&_.typeset-compact>*+*]:mt-0">
            {entry.verb && <span className="text-muted mr-1.5">{entry.verb}</span>}
            {entry.content}
          </div>
        </li>
      ))}
      {more !== undefined && more.hidden > 0 && (
        <li className="grid grid-cols-[48px_minmax(0,1fr)] gap-x-2">
          <div className="col-start-2 justify-self-start">
            <Button textRole="inline" onClick={more.onShow}>
              Show {more.hidden} more
            </Button>
          </div>
        </li>
      )}
    </ol>
  );
}
