import { type JSX } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type { AutomationRunSkip } from "@arden-hq/protocol/automations";
import { ArrowUpRight, Play } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { useLocalModels } from "@/hooks/useModelReads";
import { linksBridge } from "@/lib/desktop/bridge";
import { openTaskPeek } from "@/stores/tasks";
import { runStampParts } from "@/features/automations/components/runStampParts";
import { checkedBy, skipActions, skippedEventWords } from "@/features/automations/lib/skippedRuns";
import { quoted } from "@arden-hq/std/count";

export function SkippedRunPeekBody({
  skip,
  onRunWithEvent,
  onOpenRun,
  onOpenChat,
  onOpenPage
}: {
  skip: AutomationRunSkip;
  onRunWithEvent: () => Promise<void>;
  onOpenRun: (runId: number) => void;
  onOpenChat: (sessionId: string) => void;
  onOpenPage: (path: string) => void;
}): JSX.Element {
  const { busy, run } = useMutationState();
  const read = useLocalModels().state;
  const models = read.kind === "ready" ? read.value.models : [];
  const { subject, predicate } = skippedEventWords(skip.event);
  const sentences = skip.asked;
  const link = skip.event.link;
  const ran = skip.ran;
  const runWith = async () => {
    await run(() => onRunWithEvent());
  };
  return (
    <>
      <div className="md typeset typeset-notes">
        <p>
          <strong>{subject}</strong> {predicate}. It did not match <strong>Run only if</strong>
          {sentences.length === 0
            ? "."
            : ` ${sentences.map((sentence) => quoted(sentence)).join(" or ")}.`}
        </p>
        <p className="automation-result-peek__quiet">
          Checked by {checkedBy(skip.backend, models)}.
        </p>
        {ran !== null && <p>You ran it with this event {ranWhen(ran.at)}.</p>}
        {ran === null && skip.cancelled !== null && (
          <p>
            Your run with this event was cancelled {ranWhen(skip.cancelled.at)}, before it started.
          </p>
        )}
      </div>
      <div className="automation-result-peek__actions">
        {skipActions(skip).map((action) => {
          switch (action) {
            case "run_with_event":
              return (
                <Button
                  key={action}
                  size="sm"
                  variant="secondary"
                  leadingIcon={Play}
                  disabled={busy}
                  onClick={() => void runWith()}
                >
                  Run with this event
                </Button>
              );
            case "open_run": {
              const runId = ran?.run_id;
              return (
                runId != null && (
                  <Button
                    key={action}
                    size="sm"
                    variant="secondary"
                    trailingIcon={ArrowUpRight}
                    onClick={() => onOpenRun(runId)}
                  >
                    Open run
                  </Button>
                )
              );
            }
            case "open_chat":
              return (
                link?.kind === "chat" && (
                  <Button
                    key={action}
                    size="sm"
                    variant="quiet"
                    trailingIcon={ArrowUpRight}
                    onClick={() => onOpenChat(link.session_id)}
                  >
                    Open chat
                  </Button>
                )
              );
            case "open_page":
              return (
                link?.kind === "memory_page" && (
                  <Button
                    key={action}
                    size="sm"
                    variant="quiet"
                    trailingIcon={ArrowUpRight}
                    onClick={() => onOpenPage(link.path)}
                  >
                    Open page
                  </Button>
                )
              );
            case "open_task":
              return (
                link?.kind === "task" && (
                  <Button
                    key={action}
                    size="sm"
                    variant="quiet"
                    trailingIcon={ArrowUpRight}
                    onClick={() => openTaskPeek(link.item_id)}
                  >
                    Open Task
                  </Button>
                )
              );
            case "open_item": {
              const url = link?.kind === "connection_item" ? link.url : null;
              return (
                url !== null && (
                  <Button
                    key={action}
                    size="sm"
                    variant="quiet"
                    trailingIcon={ArrowUpRight}
                    onClick={() => void linksBridge().openExternal(url)}
                  >
                    Open item
                  </Button>
                )
              );
            }
          }
        })}
      </div>
    </>
  );
}

function ranWhen(iso: string): string {
  const stamp = runStampParts(iso);
  return stamp.day === "today" ? `at ${stamp.time}` : `on ${stamp.day} at ${stamp.time}`;
}
