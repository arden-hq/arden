import type { ValueTable } from "@/lib/valueTable";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { useState, type ReactNode } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import {
  AlertCircle,
  CancelCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  DashedCircle,
  Loader2
} from "@/components/icons";
import type { AutomationRun } from "@/api/types";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ListRow } from "@/components/ui/ListRow";
import { RowList, type RowListColumn } from "@/components/layout/RowList";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { formatDuration } from "@arden-hq/std/time";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { runStampParts } from "@/features/automations/components/runStampParts";
import {
  skippedEventWords,
  type LedgerEntry,
  LEDGER_ENTRY_KIND
} from "@/features/automations/lib/skippedRuns";
import { ICON } from "@/lib/theme/icons";

type RunGlyphStatus = AutomationRun["status"] | "skipped";

const RUN_GLYPH_STATUS: ValueTable<RunGlyphStatus> = {
  failed: "failed",
  cancelled: "cancelled",
  running: "running",
  interrupted: "interrupted",
  completed: "completed",
  blocked: "blocked",
  skipped: "skipped"
};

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
      <SkeletonGroup
        className="automation-detail__run-skeletons"
        label="Loading automation activity"
      >
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} height={42} radius={8} />
        ))}
      </SkeletonGroup>
    );
  }
  if (runsError) {
    return (
      <div className="automation-detail__notice">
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
      </div>
    );
  }
  if (ledger.length === 0) {
    return <EmptyLine>No runs yet.</EmptyLine>;
  }
  const toggleFold = (key: string) =>
    setOpenFolds((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <RowList columns={LEDGER_COLUMNS} rowSize="comfortable">
      {ledger.map((entry) =>
        entry.kind === LEDGER_ENTRY_KIND.run ? (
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

function RunRow({
  run,
  summarize,
  onOpenRun,
  canOpenRunMenu,
  onOpenRunMenu
}: RowHandlers & { run: AutomationRun }) {
  const stamp = runStampParts(run.started_at);
  const runTitle = `${stamp.day} ${stamp.time}`.trim();
  const skipped = run.skipped === null ? null : skippedEventWords(run.skipped.event);
  const summary = skipped === null ? summarize(run) : `${skipped.subject} ${skipped.predicate}`;
  return (
    <ListRow
      pressable
      data-automation-activity-row=""
      data-status={skipped === null ? run.status : "skipped"}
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
        if (event.target !== event.currentTarget) return;
        if (!canOpenRunMenu(run)) return;
        if (!isMenuKey(event)) return;
        event.preventDefault();
        onOpenRunMenu(run, runTitle, menuAtRow(event.currentTarget));
      }}
      lead={<RunStatusGlyph status={skipped === null ? run.status : "skipped"} />}
      before={[
        <time key="day" className="automation-detail__run-meta" dateTime={run.started_at}>
          {stamp.day}
        </time>,
        <time key="time" className="automation-detail__run-meta" dateTime={run.started_at}>
          {stamp.time}
        </time>
      ]}
      label={
        <span className="automation-detail__run-summary">
          <BlurSwap swapKey={summary} className="max-w-full">
            <span className="truncate">
              {skipped === null ? <InlineMarkup text={summary} /> : summary}
            </span>
          </BlurSwap>
        </span>
      }
      meta={
        <span className="automation-detail__run-meta">
          {skipped === null
            ? `${RUN_HISTORY_LABEL[run.context_mode]}, ${runDuration(run)}`
            : "Not a match"}
        </span>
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
  const newest = runs[0];
  const stamp = runStampParts(newest.started_at);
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
      before={[
        <time key="day" className="automation-detail__run-meta" dateTime={newest.started_at}>
          {stamp.day}
        </time>,
        <time key="time" className="automation-detail__run-meta" dateTime={newest.started_at}>
          {stamp.time}
        </time>
      ]}
      label={<span className="automation-detail__run-summary">{label}</span>}
      meta={<span className="automation-detail__run-meta">Not a match</span>}
      end={{ kind: "chevron", node: <ChevronDown size={ICON.XS} aria-hidden /> }}
      open={open}
      panel={children}
    />
  );
}

const RUN_HISTORY_LABEL: Record<AutomationRun["context_mode"], string> = {
  fresh: "Started fresh",
  continue: "Read the chat",
  fork: "Read a copy"
};

const RUN_STATUS_ICONS: Record<AutomationRun["status"], typeof CheckCircle2> = {
  completed: CheckCircle2,
  failed: CancelCircle,
  blocked: AlertCircle,
  running: Loader2,
  cancelled: AlertCircle,
  interrupted: AlertCircle
};

const RUN_STATUS_TONES: Record<RunGlyphStatus, StatusTone> = {
  completed: "ok",
  failed: "bad",
  blocked: "warn",
  running: "accent",
  cancelled: "warn",
  interrupted: "neutral",
  skipped: "neutral"
};

function RunStatusGlyph({ status }: { status: RunGlyphStatus }) {
  if (status === RUN_GLYPH_STATUS.skipped) {
    return (
      <StatusMark kind="glyph" tone={RUN_STATUS_TONES.skipped}>
        <DashedCircle size={ICON.SM} aria-hidden />
      </StatusMark>
    );
  }
  const StatusIcon = RUN_STATUS_ICONS[status];
  return (
    <StatusMark kind="glyph" tone={RUN_STATUS_TONES[status]}>
      <StatusIcon
        size={ICON.SM}
        spin={status === RUN_GLYPH_STATUS.running ? "loader" : undefined}
        aria-hidden
      />
    </StatusMark>
  );
}

function runDuration(run: AutomationRun): string {
  if (!run.ended_at) return "in progress";
  const milliseconds = Date.parse(run.ended_at) - Date.parse(run.started_at);
  return Number.isFinite(milliseconds) && milliseconds >= 1000
    ? formatDuration(milliseconds, { units: 1 })
    : "not recorded";
}
