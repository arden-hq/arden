import clsx from "clsx";
import { PanelRow } from "@/components/ui/PanelRows";
import { AlertCircle, CheckCircle2, Minus, Stop } from "@/components/icons";
import { MotionMark } from "@/components/ui/MotionMark";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { ICON } from "@/lib/theme/icons";
import { formatDuration } from "@arden-hq/std/time";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { elapsedSince, useTimeTicker } from "@/hooks/useTimeTicker";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import type { BackgroundAgent } from "@/stores";
import { openAgentChat } from "@/actions/agentChat";
import { type TextTone } from "@/lib/theme/textTone";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export interface RowStop {
  readonly state: RowStopState;
  readonly run: () => void;
}

type RowStopState = "idle" | "pending" | "sent" | "failed";

export function PeekAgentRow({
  agent,
  stop,
  onOpen
}: {
  agent: BackgroundAgent;
  stop: RowStop;
  onOpen?: (() => void) | undefined;
}): React.JSX.Element {
  const running = isActiveAgentStatus(agent.status);
  const failed = agent.status === BACKGROUND_AGENT_STATUS.failed;
  const progress = useSessionLiveStatus({
    sessionId: agent.childSessionId,
    runId: running ? (agent.activeRunId ?? null) : null
  });
  const canStop = agent.status === BACKGROUND_AGENT_STATUS.running && !!agent.childSessionId;
  const now = useTimeTicker(running ? 1_000 : null);

  const startedAt = progress.startedAt ? Date.parse(progress.startedAt) : undefined;
  const elapsed =
    startedAt === undefined ? null : formatDuration(elapsedSince(startedAt, now), { units: 1 });
  const open = () => (onOpen ? onOpen() : openAgentChat(agent));
  const press = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (stop.state === "pending" || stop.state === "sent" || !canStop) return;
    stop.run();
  };

  return (
    <PanelRow
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " "))
          open();
      }}
      reveal
      tone={failed ? "danger" : undefined}
      meta={elapsed ?? STATUS_WORD[agent.status]}
      lead={
        running ? (
          <span className="relative grid h-4 w-4 shrink-0 place-items-center">
            <BlurSwap swapKey={agent.status}>
              <span data-reveal-away={canStop ? "" : undefined}>
                <MotionMark motion="relay" size={ICON.XS} className="text-accent" />
              </span>
              {canStop && (
                <button
                  type="button"
                  aria-label={stop.state === "failed" ? "Retry Stop" : "Stop agent"}
                  title={stop.state === "failed" ? "Retry Stop" : "Stop agent"}
                  disabled={stop.state === "pending" || stop.state === "sent"}
                  onClick={press}
                  data-reveal
                  className="absolute inset-0 grid place-items-center rounded-mark text-muted hover:text-bad"
                >
                  <Stop size={ICON.XS} />
                </button>
              )}
            </BlurSwap>
          </span>
        ) : (
          <span className="grid h-4 w-4 place-items-center">
            <StateMark status={agent.status} />
          </span>
        )
      }
    >
      <span
        className={clsx(
          "min-w-0 flex-1 truncate text-fixed-label leading-[calc(1.25/0.875)] font-medium text-ink"
        )}
        title={agent.command}
      >
        {agent.command}
        {stop.state === "failed" && canStop ? (
          <PeekRowLine text="Stop failed. Retry" tone="bad" />
        ) : (
          progress.line && <PeekRowLine text={progress.line} tone="muted" title={progress.line} />
        )}
      </span>
    </PanelRow>
  );
}

const STATUS_WORD: Record<BackgroundAgent["status"], string> = {
  running: "running",
  waiting: "waiting",
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
  cancel_requested: "stopping"
};

function StateMark({ status }: { status: BackgroundAgent["status"] }) {
  if (status === BACKGROUND_AGENT_STATUS.completed)
    return <CheckCircle2 size={ICON.XS} aria-hidden />;
  if (status === BACKGROUND_AGENT_STATUS.failed) return <AlertCircle size={ICON.XS} aria-hidden />;
  return <Minus size={ICON.XS} aria-hidden />;
}

function PeekRowLine({ text, tone, title }: { text: string; tone: TextTone; title?: string }) {
  return (
    <span
      className={clsx(
        "flex min-w-0 text-fixed-metadata leading-[calc(1/0.75)] font-normal",
        tone === "bad" ? "text-bad" : "text-muted"
      )}
      title={title}
    >
      <BlurSwap swapKey={text} className="min-w-0">
        <span className="truncate">{text}</span>
      </BlurSwap>
    </span>
  );
}
