import { useState } from "react";
import { continueRunInChat } from "@/actions/sessions";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";

const RUN_COPY_STATE = { failed: "failed", idle: "idle", continuing: "continuing" } as const;
type RunCopyState = (typeof RUN_COPY_STATE)[keyof typeof RUN_COPY_STATE];

export function RunCopyBar({ sessionId }: { sessionId: string }): React.JSX.Element {
  const [state, setState] = useState<RunCopyState>(RUN_COPY_STATE.idle);
  const continueIt = () => {
    setState("continuing");
    continueRunInChat(sessionId).then(
      () => setState("idle"),
      () => setState("failed")
    );
  };
  return (
    <div className="reading-column pb-4">
      <div className="flex items-center justify-between gap-3 rounded-card bg-surface-soft py-2 pr-2 pl-4 text-sm text-ink-soft">
        {state === RUN_COPY_STATE.failed ? (
          <InlineError className="min-w-0 truncate">
            Couldn’t continue it in a chat. The run may still be working.
          </InlineError>
        ) : (
          <span className="min-w-0 truncate">Read-only copy of this run.</span>
        )}
        <Button size="sm" disabled={state === RUN_COPY_STATE.continuing} onClick={continueIt}>
          Continue in a chat
        </Button>
      </div>
    </div>
  );
}
