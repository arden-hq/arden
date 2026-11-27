import { InlineError } from "@/components/ui/InlineError";
import type { InboxItem } from "@/api/inbox";
import { useMutationState } from "@/hooks/useMutationState";
import { Button } from "@/components/ui/Button";
import { resumePausedAutomation } from "@/actions/inbox";
import { reportActionFailure } from "@/lib/format/actionFailure";

interface InboxRowActionsProps {
  item: InboxItem;
  mutable: boolean;
}

export function InboxRowActions({ item, mutable }: InboxRowActionsProps): React.JSX.Element | null {
  switch (item.source) {
    case "failure":
      return item.automation_paused && item.origin.kind === "automation" ? (
        <ResumeAutomation taskId={item.origin.automation_task_id} mutable={mutable} />
      ) : null;
    case "question":
    case "approval":
    case "blocked_task":
    case "incident":
    case "plan_limit":
      return null;
  }
}

function ResumeAutomation({ taskId, mutable }: { taskId: string; mutable: boolean }) {
  const { busy, error: failure, run } = useMutationState();
  const resume = async () => {
    if (busy || !mutable) return;
    await run(
      () => resumePausedAutomation(taskId),
      (error) => reportActionFailure("resume paused Automation", error, { context: { taskId } })
    );
  };
  return (
    <div className="inbox-row-answer">
      <span>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !mutable}
          onClick={() => void resume()}
        >
          {busy ? "Resuming…" : "Resume"}
        </Button>
      </span>
      {failure !== null && <InlineError>Couldn’t resume this Automation. {failure}</InlineError>}
    </div>
  );
}
