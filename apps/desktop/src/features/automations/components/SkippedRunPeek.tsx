import { type JSX } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type { AutomationRunSkip } from "@arden-hq/protocol/automations";
import { ArrowUpRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Stack } from "@/components/layout/Layout";
import { useLocalModels } from "@/hooks/useModelReads";
import { linksBridge } from "@/lib/desktop/bridge";
import { openTaskPeek } from "@/stores/tasks";
import { RUN_STAMP_TODAY, runStampParts } from "@/features/automations/components/runStampParts";
import {
  checkedBy,
  skipActions,
  skippedEventWords,
  SKIP_ACTION
} from "@/features/automations/lib/skippedRuns";
import { quoted } from "@arden-hq/std/count";
import { AUTOMATION_EVENT_LINK_KIND } from "@/lib/protocolValues/automations";
import { LOAD_PHASE } from "@/lib/data/loadView";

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
  const models = read.kind === LOAD_PHASE.ready ? read.value.models : [];
  const { subject, predicate } = skippedEventWords(skip.event);
  const sentences = skip.asked;
  const link = skip.event.link;
  const ran = skip.ran;
  const runWith = async () => {
    await run(() => onRunWithEvent());
  };
  return (
    <Stack gap="lg">
      <div className="md typeset typeset-notes typeset-compact">
        <p>
          <strong>{subject}</strong> {predicate}. It did not match <strong>Run only if</strong>
          {sentences.length === 0
            ? "."
            : ` ${sentences.map((sentence) => quoted(sentence)).join(" or ")}.`}
        </p>
        <p className="text-muted">Checked by {checkedBy(skip.backend, models)}.</p>
        {ran !== null && <p>You ran it with this event {ranWhen(ran.at)}.</p>}
        {ran === null && skip.cancelled !== null && (
          <p>
            Your run with this event was cancelled {ranWhen(skip.cancelled.at)}, before it started.
          </p>
        )}
      </div>
      <Stack row>
        {skipActions(skip).map((action) => {
          switch (action) {
            case SKIP_ACTION.runWithEvent:
              return (
                <Button
                  key={action}
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void runWith()}
                >
                  Run with this event
                </Button>
              );
            case SKIP_ACTION.openRun: {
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
            case SKIP_ACTION.openChat:
              return (
                link?.kind === AUTOMATION_EVENT_LINK_KIND.chat && (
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
            case SKIP_ACTION.openPage:
              return (
                link?.kind === AUTOMATION_EVENT_LINK_KIND.memoryPage && (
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
            case SKIP_ACTION.openTask:
              return (
                link?.kind === AUTOMATION_EVENT_LINK_KIND.task && (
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
            case SKIP_ACTION.openItem: {
              const url =
                link?.kind === AUTOMATION_EVENT_LINK_KIND.connectionItem ? link.url : null;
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
      </Stack>
    </Stack>
  );
}

function ranWhen(iso: string): string {
  const stamp = runStampParts(iso);
  return stamp.day === RUN_STAMP_TODAY ? `at ${stamp.time}` : `on ${stamp.day} at ${stamp.time}`;
}
