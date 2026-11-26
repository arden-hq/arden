import { pageBefore } from "@/api/chat";
import { useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { type ActivityItem } from "@/stores";
import { activityItemsOf } from "@/stores/activity-item";
import { WorkEvidence } from "@/features/chat/components/WorkEvidence";
import { WorkResults } from "@/features/chat/components/WorkResults";
import { Button } from "@/components/ui/Button";
import { useCachedRead } from "@/hooks/useCachedRead";
import { loadTurnWorkPage } from "@/actions/turnWork";

export function SavedAgentWork({
  sessionId,
  turnId
}: {
  sessionId: string;
  turnId: string;
}): React.JSX.Element {
  const [before, setBefore] = useState<string>();
  const read = useCachedRead(JSON.stringify([sessionId, turnId, before]), async () => {
    const loaded = await loadTurnWorkPage({ sessionId, turnId, ...(before ? { before } : {}) });
    return {
      steps: loaded.items.flatMap(activityItemsOf),
      earlier: loaded.page.has_more_before ? (pageBefore(loaded.page) ?? undefined) : undefined
    };
  });
  const page = read.value;
  return (
    <>
      <WorkResults items={[]}>
        {[
          read.loading && <Skeleton key="loading" height="1.75rem" />,
          read.error && (
            <Button key="failure" variant="ghost" onClick={() => void read.refresh()}>
              Couldn’t load results. Retry
            </Button>
          ),
          page?.earlier && (
            <Button key="earlier" variant="ghost" onClick={() => setBefore(page.earlier)}>
              Earlier results
            </Button>
          ),
          before && (
            <Button key="latest" variant="ghost" onClick={() => setBefore(undefined)}>
              Latest results
            </Button>
          )
        ]}
      </WorkResults>
      <WorkEvidence items={page?.steps ?? []} sessionId={sessionId} />
    </>
  );
}

export function AgentWork({
  steps,
  sessionId
}: {
  steps: ActivityItem[];
  sessionId: string | null;
}): React.JSX.Element {
  return <WorkEvidence items={steps} sessionId={sessionId} />;
}
