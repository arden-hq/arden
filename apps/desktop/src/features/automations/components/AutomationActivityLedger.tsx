import { formatDuration } from "@arden-hq/std/time";
import { useState, type ReactNode } from "react";
import type { AutomationRun } from "@/api/types";
import {
  AlertCircle,
  CancelCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  DashedCircle,
  Loader2
} from "@/components/icons";
import { MetaText, RunSummary } from "@/components/layout/DetailText";
import { ListLoading } from "@/components/layout/ListState";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { RowList, type RowListColumn } from "@/components/layout/RowList";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ListRow } from "@/components/ui/ListRow";
import { Skeleton } from "@/components/ui/Skeleton";
import { StatusMark } from "@/components/ui/StatusMark";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import {
  runStampParts,
  skippedEventWords,
  type LedgerEntry
} from "@/features/automations/lib/automationRuns";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { ICON } from "@/lib/theme/icons";
import type { StatusTone } from "@/lib/theme/statusTone";

type RunStatus = AutomationRun["status"];

interface RowHandlers {
  summarize: (run: AutomationRun) => string;
  onOpenRun: (run: AutomationRun, runTitle: string) => void;
  canOpenRunMenu: (run: AutomationRun) => boolean;
  onOpenRunMenu: (run: AutomationRun, runTitle: string, position: ContextMenuPosition) => void;
}

const LEDGER_COLUMNS = [
  { slot: "lead", size: "content" },
  { slot: "before-0", size: "content" },
  { slot: "before-1", size: "content", narrow: "hide" },
  { slot: "body", size: "fill" },
  { slot: "meta", size: "content", narrow: "hide" },
  { slot: "end", size: "content", narrow: "hide" }
] satisfies readonly RowListColumn[];

const RUN_HISTORY_LABEL: Record<AutomationRun["context_mode"], string> = {
  fresh: "Started fresh",
  continue: "Read the chat",
  fork: "Read a copy"
};

const RUN_STATUS_STYLE: Record<RunStatus, { tone: StatusTone; Icon: typeof CheckCircle2 }> = {
  completed: { tone: "ok", Icon: CheckCircle2 },
  failed: { tone: "bad", Icon: CancelCircle },
  blocked: { tone: "warn", Icon: AlertCircle },
  running: { tone: "accent", Icon: Loader2 },
  cancelled: { tone: "warn", Icon: AlertCircle },
  interrupted: { tone: "neutral", Icon: AlertCircle },
  skipped: { tone: "neutral", Icon: DashedCircle }
};

function RunStatusGlyph({ status }: { status: RunStatus }) {
  const { tone, Icon } = RUN_STATUS_STYLE[status];
  return (
    <StatusMark kind="glyph" tone={tone}>
      <Icon size={ICON.SM} spin={status === "running" ? "loader" : undefined} aria-hidden />
    </StatusMark>
  );
}

function stampCells(iso: string) {
  const stamp = runStampParts(iso);
  return {
    stamp,
    cells: [
      <MetaText as="time" key="day" dateTime={iso}>
        {stamp.day}
      </MetaText>,
      <MetaText as="time" key="time" dateTime={iso}>
        {stamp.time}
      </MetaText>
    ]
  };
}

function runDuration(run: AutomationRun): string {
  if (run.status === "running") return "in progress";
  const ms = Date.parse(run.ended_at) - Date.parse(run.started_at);
  return Number.isFinite(ms) && ms >= 1000 ? formatDuration(ms, { units: 1 }) : "not recorded";
}

function RunRow({
  run,
  summarize,
  onOpenRun,
  canOpenRunMenu,
  onOpenRunMenu
}: RowHandlers & { run: AutomationRun }) {
  const { stamp, cells } = stampCells(run.started_at);
  const runTitle = `${stamp.day} ${stamp.time}`.trim();
  const skipped = run.status === "skipped" ? skippedEventWords(run.skip.event) : null;
  const summary = skipped === null ? summarize(run) : `${skipped.subject} ${skipped.predicate}`;
  return (
    <ListRow
      pressable
      data-automation-activity-row=""
      data-status={run.status}
      data-run-peek-owner=""
      aria-label={
        skipped === null
          ? `${stamp.day} ${stamp.time}: ${run.status}. ${run.context_mode} context. ${inlineLabel(summary)}`
          : `${stamp.day} ${stamp.time}: skipped. ${summary}. Not a match.`
      }
      onClick={() => onOpenRun(run, runTitle)}
      onContextMenu={
        canOpenRunMenu(run)
          ? (event) => {
              event.preventDefault();
              onOpenRunMenu(run, runTitle, menuAtPointer(event));
            }
          : undefined
      }
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !canOpenRunMenu(run) || !isMenuKey(event))
          return;
        event.preventDefault();
        onOpenRunMenu(run, runTitle, menuAtRow(event.currentTarget));
      }}
      lead={<RunStatusGlyph status={run.status} />}
      before={cells}
      label={
        <RunSummary>
          <BlurSwap swapKey={summary} className="max-w-full">
            <span className="truncate">
              {skipped === null ? <InlineMarkup text={summary} /> : summary}
            </span>
          </BlurSwap>
        </RunSummary>
      }
      meta={
        <MetaText>
          {skipped === null
            ? `${RUN_HISTORY_LABEL[run.context_mode]}, ${runDuration(run)}`
            : "Not a match"}
        </MetaText>
      }
      end={{ kind: "chevron", node: <ChevronRight size={ICON.XS} aria-hidden /> }}
    />
  );
}

function SkipFold({
  runs,
  open,
  onToggle,
  children
}: {
  runs: readonly [AutomationRun, ...AutomationRun[]];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { stamp, cells } = stampCells(runs[0].started_at);
  const label = `${runs.length} events skipped`;
  return (
    <ListRow
      as="button"
      data-automation-activity-row=""
      data-status="skipped"
      data-fold=""
      aria-expanded={open}
      aria-label={`${stamp.day} ${stamp.time}: ${label}. Not a match.`}
      onClick={onToggle}
      lead={<RunStatusGlyph status="skipped" />}
      before={cells}
      label={<RunSummary>{label}</RunSummary>}
      meta={<MetaText>Not a match</MetaText>}
      end={{ kind: "chevron", node: <ChevronDown size={ICON.XS} aria-hidden /> }}
      open={open}
      lazy
      panel={children}
    />
  );
}

export function AutomationActivityLedger({
  runs,
  runsError,
  ledger,
  onRetry,
  ...handlers
}: RowHandlers & {
  runs: AutomationRun[] | null;
  runsError: string | null;
  ledger: readonly LedgerEntry[];
  onRetry: () => void;
}): React.JSX.Element {
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  if (runs === null) {
    return (
      <ListLoading label="Loading automation activity">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} height={42} radius={8} />
        ))}
      </ListLoading>
    );
  }
  if (runsError) {
    return (
      <NoticeSlot kind="activity">
        <Callout
          tone="bad"
          title="Couldn’t load activity"
          action={
            <Button variant="quiet" size="sm" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {runsError}
        </Callout>
      </NoticeSlot>
    );
  }
  if (ledger.length === 0) return <EmptyLine>No runs yet.</EmptyLine>;

  const toggleFold = (key: string) =>
    setOpenFolds((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <RowList columns={LEDGER_COLUMNS} rowSize="comfortable">
      {ledger.map((entry) =>
        entry.kind === "run" ? (
          <RunRow key={entry.run.id} run={entry.run} {...handlers} />
        ) : (
          <SkipFold
            key={entry.key}
            runs={entry.runs}
            open={openFolds.has(entry.key)}
            onToggle={() => toggleFold(entry.key)}
          >
            {entry.runs.map((run) => (
              <RunRow key={run.id} run={run} {...handlers} />
            ))}
          </SkipFold>
        )
      )}
    </RowList>
  );
}
