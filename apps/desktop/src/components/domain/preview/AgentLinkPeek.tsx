import { isExecutingRunStatus } from "@arden-hq/protocol/runs";
import { ICON } from "@/lib/theme/icons";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { Spinner } from "@/components/ui/Spinner";
import { serverModelsRemote } from "@/stores/server-lists";
import { useMemo } from "react";
import { agentPeekState, type AgentPeekStatus } from "./agentPeekState";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import type { SessionListItem } from "@/api/types";
import { useSessionSync } from "@/session-sync/useSessionSync";
import { selectReadingMessage } from "@/session-sync/documentSelectors";
import { projectSessionDocumentUi } from "@/session-sync/uiProjection";
import { useRunDetail } from "@/hooks/useRunDetail";
import { activityItemsOf } from "@/stores/activity-item";
import { activityItemStatus } from "@/domain/activity/agent";
import { MotionMark } from "@/components/ui/MotionMark";
import {
  Activity01,
  Bot,
  CheckCircle2,
  AlertCircle,
  Folder,
  Pause,
  Sparkles,
  X
} from "@/components/icons";
import {
  SESSION_PROJECTION_KIND,
  SESSION_RUN_STATE_KIND,
  SESSION_SYNC_STATE_PHASE
} from "@/session-sync/stateMachineTypes";
import { AGENT_PEEK_STATUS } from "@/components/domain/preview/agentPeekState";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";

export function AgentLinkPeek({ session }: { session: SessionListItem }): React.JSX.Element {
  const sync = useSessionSync({ sessionId: session.session_id });
  const projection = useMemo(
    () =>
      sync?.projection.kind === SESSION_PROJECTION_KIND.authoritative
        ? projectSessionDocumentUi(sync.projection.document)
        : undefined,
    [sync]
  );
  const selection = projection?.selection;
  const current = agentPeekState(selection, session.run_status);
  const runId = current.runId ?? session.latest_run_id ?? session.active_run_id;
  const detail = useRunDetail(runId, {
    epoch:
      current.status === AGENT_PEEK_STATUS.running || current.status === AGENT_PEEK_STATUS.waiting
  });
  const run = detail?.run_id === runId ? detail : undefined;
  const presentation = agentPeekState(selection, run?.status ?? session.run_status);
  const status = presentation.status;
  const running = isExecutingRunStatus(status);
  const liveStatus = running || status === AGENT_PEEK_STATUS.waiting;
  const catalog = serverModelsRemote.useValue();
  const steps =
    projection?.items
      .filter(
        (item) =>
          selection?.run.kind === SESSION_RUN_STATE_KIND.running &&
          item.turnId === selection.run.turnId
      )
      .flatMap(activityItemsOf) ?? [];
  const call = liveStatus
    ? steps.findLast(
        (item) => !item.parentToolId && activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing
      )
    : undefined;
  const live = useSessionLiveStatus({
    sessionId: session.session_id,
    runId: liveStatus ? (runId ?? null) : null,
    live: {
      control: presentation.control,
      reading: selection !== undefined && selectReadingMessage(selection),
      work: call ? "tool" : "model",
      call: call ?? null,
      thinking: false,
      answering: false
    }
  });
  const statusText = agentStatusText(status);
  const activity = liveStatus ? live.readout.text : undefined;
  const text =
    sync?.phase === SESSION_SYNC_STATE_PHASE.failed
      ? "Couldn’t load current activity"
      : (activity ?? statusText);
  const model = runId ? run?.model_id : session.chat_model;
  const StatusIcon = statusIcons[status];
  return (
    <>
      <header className="object-preview__head">
        <div className="flex items-start gap-2">
          <span className="shrink-0 text-muted mt-0.5" role="img" aria-label={statusText}>
            {running ? <MotionMark motion="relay" size={ICON.SM} /> : <StatusIcon size={ICON.SM} />}
          </span>
          <b className="agent-link-peek__name">{session.name?.trim() || "Agent"}</b>
        </div>
      </header>
      <div className="agent-link-peek__meta">
        <div className="agent-link-peek__row text-ink-soft">
          <Activity01 size={ICON.XS} aria-hidden />
          {status === AGENT_PEEK_STATUS.unknown && !activity ? (
            <Spinner label="Loading activity" />
          ) : (
            <span>{text}</span>
          )}
        </div>
        {model && (
          <div className="agent-link-peek__row">
            <Sparkles size={ICON.XS} aria-hidden />
            <span>{pickModelName(model, catalog)}</span>
          </div>
        )}
        {session.agent_workspace && (
          <div className="agent-link-peek__row">
            <Folder size={ICON.XS} aria-hidden />
            <span className="font-mono">{session.agent_workspace}</span>
          </div>
        )}
      </div>
    </>
  );
}

const statusIcons = {
  running: Bot,
  pending: Bot,
  unknown: Bot,
  completed: CheckCircle2,
  waiting: Pause,
  interrupted: Pause,
  error: AlertCircle,
  cancelled: X
} satisfies Record<AgentPeekStatus, typeof Bot>;

function agentStatusText(status: AgentPeekStatus): string {
  switch (status) {
    case AGENT_PEEK_STATUS.running:
      return "Replying";
    case AGENT_PEEK_STATUS.pending:
      return "Queued";
    case AGENT_PEEK_STATUS.waiting:
      return "Asking";
    case AGENT_PEEK_STATUS.completed:
      return "Finished";
    case AGENT_PEEK_STATUS.cancelled:
      return "Stopped";
    case AGENT_PEEK_STATUS.interrupted:
      return "Interrupted";
    case AGENT_PEEK_STATUS.error:
      return "Failed";
    case AGENT_PEEK_STATUS.unknown:
      return "Not known yet";
  }
}
