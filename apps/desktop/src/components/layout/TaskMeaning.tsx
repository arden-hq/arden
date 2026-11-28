import type { ReactNode } from "react";
import { Card } from "@/components/layout/Layout";
import { CONTENT_LINE } from "@/components/ui/ListRow";

export function TaskMeaning({
  context,
  actor,
  action,
  children
}: {
  readonly context: ReactNode;
  readonly actor: ReactNode;
  readonly action: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className={`flex-none ${CONTENT_LINE}`}>
      <Card label="Task meaning">
        <div className="grid gap-1.5 flex-none text-ink-soft text-label leading-[var(--leading-reading)]">
          {context && (
            <div className="min-w-0 my-0 grid gap-0.5 [&_.typeset-compact]:line-clamp-2 [&_.typeset-compact]:my-0 [&_.typeset-compact>p]:line-clamp-2 [&_.typeset-compact>p]:my-0 [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:inline [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:my-0 [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:text-ink [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:[font-family:inherit] [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:[font-size:inherit] [&_.typeset-compact_:is(h1,h2,h3,h4,h5,h6)]:[line-height:inherit]">
              <span className="inline-block mr-2 text-muted text-metadata font-medium leading-[var(--leading-metadata)]">
                Context
              </span>
              {context}
            </div>
          )}
          <div className="min-w-0 my-0 flex items-baseline [&_strong]:text-ink [&_strong]:font-medium">
            <span className="inline-block mr-2 text-muted text-metadata font-medium leading-[var(--leading-metadata)]">
              Next
            </span>
            <div className="min-w-0 wrap-anywhere [&_.typeset-compact]:inline [&_.typeset-compact]:my-0 [&_.typeset-compact>p]:inline [&_.typeset-compact>p]:my-0">
              {actor && <strong className="mr-1.5">{actor}</strong>}
              {action}
            </div>
          </div>
        </div>
      </Card>
      {children}
    </div>
  );
}
