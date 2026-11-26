import type { ReactNode } from "react";
import { Card } from "@/components/layout/Layout";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import "./task-meaning.css";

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
    <div className={`task-peek__meaning-region ${CONTENT_LINE}`}>
      <Card label="Task meaning">
        <div className="task-peek__meaning">
          {context && (
            <div className="task-peek__meaning-context">
              <span className="task-peek__meaning-label">Context</span>
              {context}
            </div>
          )}
          <p className="task-peek__meaning-next">
            <span className="task-peek__meaning-label">Next</span>
            <span>
              {actor && <strong className="mr-1.5">{actor}</strong>}
              {action}
            </span>
          </p>
        </div>
      </Card>
      {children}
    </div>
  );
}
