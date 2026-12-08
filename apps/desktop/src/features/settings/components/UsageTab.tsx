import type { SessionType } from "@arden-hq/protocol";
import {
  PLAN_LIMIT_REACHED,
  PLAN_NAME,
  RUN_MODEL,
  USAGE_SPACE,
  usageGroup,
  type PlanWindow,
  type UsageDailyCell,
  type UsageGroup,
  type UsageReport
} from "@arden-hq/protocol/runs";
import { nameText } from "@arden-hq/protocol/sessions";
import {
  effectiveBackgroundLimitWire,
  KEEP_GOING,
  LIMIT_SETTINGS_CHANGE
} from "@arden-hq/protocol/settings";
import { compactCount, groupedCount } from "@arden-hq/std/count";
import { upperFirst } from "@arden-hq/std/text";
import { utcDay } from "@arden-hq/std/time";
import { useMemo, useState, type ComponentProps, type JSX, type ReactNode } from "react";
import { askArden, navigateToSession } from "@/actions/navigation";
import { getUsageReportApi } from "@/api/usage";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { DataCell, DataLine, DataTable } from "@/components/layout/DataTable";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows, SettingsValue } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { ChartLegend } from "@/components/ui/charts/ChartLegend";
import { ChartNote } from "@/components/ui/charts/ChartNote";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { SERIES_COUNT, seriesColor } from "@/components/ui/charts/series";
import { StackedColumns } from "@/components/ui/charts/StackedColumns";
import { Meter, MeterField, SegmentedMeter } from "@/components/ui/Meter";
import {
  SettingsError,
  SettingsFigures,
  SettingsSegmented,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSliderRow
} from "@/features/settings/components/SettingsPage";
import { useQuery } from "@tanstack/react-query";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { queryClient } from "@/lib/data/queryClient";
import { modelTail } from "@/lib/models/modelNames";
import { creditBalance, planStop, resetPhrase, stopPercent, windowName } from "@/lib/planLimits";
import { useStore } from "@/stores";
import { editPlanLimits, updatePlanLimits, usePlanLimitsStore } from "@/stores/plan-limits";

type RangeDays = 1 | 7 | 30;
type RangeKey = `${RangeDays}`;
type GroupBy = "source" | "model" | "kind";
type SeriesRow = { total: number; output: number; cacheRead: number; runs: number };
type Series = { key: string; label: string; rows: Map<string, SeriesRow>; window: SeriesRow };

const RANGE_OPTIONS: ReadonlyArray<{ value: RangeKey; label: string }> = [
  { value: "1", label: "Today" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" }
];
const RANGE_BY_KEY: Record<RangeKey, RangeDays> = { "1": 1, "7": 7, "30": 30 };
const GROUP_OPTIONS: ReadonlyArray<{ value: GroupBy; label: string }> = [
  { value: "source", label: "Source" },
  { value: "model", label: "Model" },
  { value: "kind", label: "Kind" }
];
const GROUP_LABELS: Record<UsageGroup, string> = {
  chats: "Chats",
  automations: "Automations",
  upkeep: "Upkeep",
  safety: "Safety"
};
const SESSION_TYPE_LABEL: Record<SessionType, string> = {
  chat: "Chat",
  channel: "Automation",
  agent: "Agent"
};
const ARDEN_STOPS = [80, 90, 95, 100, null] as const;
const BACKGROUND_STOPS = [50, 60, 70, 80, 90, 95, 100, null] as const;

const zeroRow = (): SeriesRow => ({ total: 0, output: 0, cacheRead: 0, runs: 0 });
const fmtUtc = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const dayLabel = (iso: string) => fmtUtc(iso, { weekday: "short", day: "numeric" });
const longDay = (iso: string) => fmtUtc(iso, { weekday: "short", day: "numeric", month: "short" });
const share = (value: number, of: number) => {
  if (of === 0 || value === 0) return "0%";
  const pct = Math.round((value / of) * 100);
  return pct === 0 ? "<1%" : `${pct}%`;
};
const addRow = (t: SeriesRow, r: SeriesRow): SeriesRow => {
  t.total += r.total;
  t.output += r.output;
  t.cacheRead += r.cacheRead;
  t.runs += r.runs;
  return t;
};
const addCell = (t: SeriesRow, c: UsageDailyCell): void => {
  t.total += c.total;
  t.output += c.output;
  t.cacheRead += c.cache_read;
  if (c.kind === "chat") t.runs += c.runs;
};
const scopedRow = (s: Series, day: string | null) =>
  day === null ? s.window : (s.rows.get(day) ?? zeroRow());
const gridStep = (max: number) => {
  const p = 10 ** Math.floor(Math.log10(max));
  const r = max / p;
  if (r >= 5) return p;
  return r >= 2 ? p / 2 : p / 5;
};

function cellIdentity(cell: UsageDailyCell, groupBy: GroupBy): { key: string; label: string } {
  const group = usageGroup(cell.kind, cell.origin);
  if (groupBy === "model")
    return cell.model.kind === RUN_MODEL.model
      ? { key: `model:${cell.model.model_id}`, label: modelTail(cell.model.model_id) }
      : { key: "unknown-model", label: "unknown" };
  if (groupBy === "kind") return { key: `group:${group}`, label: GROUP_LABELS[group] };
  if (cell.space.kind === USAGE_SPACE.space)
    return { key: `space:${cell.space.space_id}`, label: cell.space.name };
  if (cell.space.kind === USAGE_SPACE.removed)
    return { key: "removed-spaces", label: "Removed space" };
  return { key: `group:${group}`, label: GROUP_LABELS[group] };
}

function buildSeries(cells: ReadonlyArray<UsageDailyCell>, groupBy: GroupBy): Series[] {
  const byKey = new Map<string, Series>();
  for (const cell of cells) {
    const { key, label } = cellIdentity(cell, groupBy);
    const s = byKey.get(key) ?? { key, label, rows: new Map(), window: zeroRow() };
    const row = s.rows.get(cell.day) ?? zeroRow();
    addCell(row, cell);
    s.rows.set(cell.day, row);
    addCell(s.window, cell);
    byKey.set(key, s);
  }
  const ordered = [...byKey.values()].sort((a, b) => b.window.total - a.window.total);
  if (ordered.length <= SERIES_COUNT) return ordered;
  const other: Series = { key: "overflow", label: "Other", rows: new Map(), window: zeroRow() };
  for (const s of ordered.slice(SERIES_COUNT - 1)) {
    addRow(other.window, s.window);
    for (const [day, row] of s.rows)
      other.rows.set(day, addRow(other.rows.get(day) ?? zeroRow(), row));
  }
  return [...ordered.slice(0, SERIES_COUNT - 1), other];
}

function backgroundWork(daily: ReadonlyArray<UsageDailyCell>) {
  const byPlace = new Map<
    string,
    { spaceId: string | null; name: string; total: number; runs: number }
  >();
  for (const cell of daily) {
    if (cell.origin !== "automation" || cell.kind !== "chat") continue;
    const isSpace = cell.space.kind === USAGE_SPACE.space;
    const name = isSpace ? cell.space.name : "Outside Spaces";
    const cur = byPlace.get(name) ?? {
      spaceId: isSpace ? cell.space.space_id : null,
      name,
      total: 0,
      runs: 0
    };
    byPlace.set(name, { ...cur, total: cur.total + cell.total, runs: cur.runs + cell.runs });
  }
  return [...byPlace.values()].sort((a, b) => b.total - a.total);
}

const readUsage = async (range: RangeDays): Promise<{ range: RangeDays; report: UsageReport }> => ({
  range,
  report: await getUsageReportApi(range)
});

function UsageDataTable({
  label,
  columns,
  loading,
  skeletonCount = 1,
  emptyText,
  empty,
  children
}: {
  label: string;
  columns: NonNullable<ComponentProps<typeof DataTable>["columns"]>;
  loading: boolean;
  skeletonCount?: number;
  emptyText?: string;
  empty?: boolean;
  children: ReactNode;
}) {
  return (
    <DataTable ruled label={label} columns={columns}>
      {loading &&
        Array.from({ length: skeletonCount }, (_, i) => (
          <DataLine key={i}>
            {columns.map((col, ci) => {
              let skeleton: ReactNode = null;
              if (ci === 0) skeleton = <SettingsSkeleton width={140} />;
              else if (col.label === "Tokens") skeleton = <SettingsSkeleton width={40} />;
              return (
                <DataCell key={ci} kind={col.kind}>
                  {skeleton}
                </DataCell>
              );
            })}
          </DataLine>
        ))}
      {!loading && empty && emptyText && (
        <DataLine>
          <DataCell span={columns.length}>{emptyText}</DataCell>
        </DataLine>
      )}
      {children}
    </DataTable>
  );
}

export function UsageTab(): React.JSX.Element {
  const closePanel = useStore((s) => s.closePanel);
  const [range, setRange] = useState<RangeDays>(7);
  const [groupBy, setGroupBy] = useState<GroupBy>("source");
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const usage = useQuery(
    {
      queryKey: ["usage", range],
      queryFn: () => readUsage(range)
    },
    queryClient
  );
  const report = usage.data?.report ?? null;
  const error = usage.error?.message ?? null;

  const series = useMemo(
    () => (report === null ? [] : buildSeries(report.daily, groupBy)),
    [report, groupBy]
  );
  const days = useMemo(() => {
    if (report === null) return [];
    const [y = 0, m = 1, d = 1] = report.since.split("-").map(Number);
    return Array.from({ length: report.days }, (_, i) => utcDay(Date.UTC(y, m - 1, d + i)));
  }, [report]);
  const background = useMemo(() => (report === null ? [] : backgroundWork(report.daily)), [report]);

  if (error !== null && report === null) {
    return (
      <SettingsError
        title="Couldn’t read usage"
        message={error}
        onRetry={() => void usage.refetch()}
      />
    );
  }

  const totals = series.reduce((acc, entry) => addRow(acc, scopedRow(entry, focusDay)), zeroRow());
  const lastDay = days[days.length - 1] ?? report?.since ?? "";
  const loading = report === null;
  const skel = <SettingsSkeleton width={70} />;
  const input = totals.total - totals.output;
  const rangeText =
    range === 1
      ? longDay(lastDay)
      : `${fmtUtc(report?.since ?? "", { day: "numeric", month: "short" })} – ${fmtUtc(lastDay, { day: "numeric", month: "short" })}`;

  return (
    <>
      <PlanLimitsSection />
      <SettingsFigures
        figures={[
          {
            label: "Total tokens",
            value: loading ? skel : compactCount(totals.total),
            sub: loading ? "" : rangeText
          },
          {
            label: "Not from cache",
            value: loading ? skel : compactCount(totals.total - totals.cacheRead),
            sub: loading ? "" : `${compactCount(totals.output)} of it output`
          },
          {
            label: "From cache",
            value: loading
              ? skel
              : `${input === 0 ? 0 : Math.round((totals.cacheRead / input) * 100)}%`,
            sub: loading ? "" : `${compactCount(totals.cacheRead)} of input`
          },
          {
            label: "Runs",
            value: loading ? skel : groupedCount(totals.runs),
            sub: loading ? "" : "recorded"
          }
        ]}
      />

      <Section
        label="By day"
        end={{
          kind: "value",
          node: (
            <Stack row gap="section">
              <SettingsSegmented
                variant="pill"
                size="md"
                label="Usage window"
                value={`${range}`}
                options={RANGE_OPTIONS}
                onChange={(key) => {
                  setRange(RANGE_BY_KEY[key]);
                  setFocusDay(null);
                  setPickedKey(null);
                }}
              />
              <SettingsSegmented
                variant="pill"
                size="md"
                label="Usage grouping"
                value={groupBy}
                options={GROUP_OPTIONS}
                onChange={(v) => {
                  setGroupBy(v);
                  setPickedKey(null);
                }}
              />
            </Stack>
          )
        }}
      >
        <SettingsRows>
          {!loading && range === 1 && (
            <div key={groupBy} className="usage-compo">
              <CompositionBar series={series} day={lastDay} />
            </div>
          )}
          {!loading && range !== 1 && (
            <StackedColumns
              key={`${range}:${groupBy}`}
              label="Stacked daily token usage"
              columns={days.map((day) => ({
                key: day,
                axisLabel: dayLabel(day),
                tipTitle: longDay(day),
                focusLabel: `Focus ${longDay(day)}`,
                parts: series
                  .map((e, i) => ({
                    key: e.key,
                    label: e.label,
                    color: seriesColor(i),
                    value: e.rows.get(day)?.total ?? 0
                  }))
                  .filter((p) => p.value > 0)
              }))}
              gridStep={gridStep}
              focusKey={focusDay}
              pickedKey={pickedKey}
              format={compactCount}
              onToggleFocus={(day) => setFocusDay((cur) => (cur === day ? null : day))}
            />
          )}
          <UsageDataTable
            label="Usage by day"
            loading={loading}
            skeletonCount={3}
            columns={[
              { label: GROUP_OPTIONS.find((e) => e.value === groupBy)?.label ?? "", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Share", kind: "number" }
            ]}
          >
            {series.map((entry, i) => {
              const value = scopedRow(entry, focusDay).total;
              return (
                <DataLine
                  key={entry.key}
                  pressed={pickedKey === entry.key}
                  label={`Show only ${entry.label}`}
                  onPress={() => setPickedKey((cur) => (cur === entry.key ? null : entry.key))}
                >
                  <DataCell>
                    <ChartKey color={seriesColor(i)}>{entry.label}</ChartKey>
                  </DataCell>
                  <DataCell kind="number">{compactCount(value)}</DataCell>
                  <DataCell kind="share">{share(value, totals.total)}</DataCell>
                </DataLine>
              );
            })}
          </UsageDataTable>
        </SettingsRows>
      </Section>

      <Section label="Top chats" anchor="usage-top-chats">
        <SettingsRows>
          <UsageDataTable
            label="Top chats by usage"
            loading={loading}
            empty={!loading && report.top_sessions.length === 0}
            emptyText="No chats used tokens in this period."
            columns={[
              { label: "Chat", kind: "text" },
              { label: "Where", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Runs", kind: "number" }
            ]}
          >
            {report?.top_sessions.map((row) => (
              <DataLine
                key={row.session_id}
                label={`Open ${nameText(row.name) ?? "Untitled"}`}
                onPress={() => {
                  closePanel("settings");
                  void navigateToSession(row.session_id);
                }}
              >
                <DataCell>{nameText(row.name) ?? "Untitled"}</DataCell>
                <DataCell>
                  {row.space.kind === USAGE_SPACE.space ? (
                    <SpaceName spaceKey={row.space.space_id}>{row.space.name}</SpaceName>
                  ) : (
                    SESSION_TYPE_LABEL[row.session_type]
                  )}
                </DataCell>
                <DataCell kind="number">{compactCount(row.total)}</DataCell>
                <DataCell kind="number">{groupedCount(row.runs)}</DataCell>
              </DataLine>
            ))}
          </UsageDataTable>
        </SettingsRows>
      </Section>

      <Section label="Background work" anchor="usage-background">
        <SettingsRows>
          <UsageDataTable
            label="Background work usage"
            loading={loading}
            empty={!loading && background.length === 0}
            emptyText="No background work recorded for this period."
            columns={[
              { label: "Where it reports", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Runs", kind: "number" },
              { label: "Per run", kind: "number" }
            ]}
          >
            {background.map((row) => (
              <DataLine key={row.name}>
                <DataCell>
                  {row.spaceId === null ? (
                    row.name
                  ) : (
                    <SpaceName spaceKey={row.spaceId}>{row.name}</SpaceName>
                  )}
                </DataCell>
                <DataCell kind="number">{compactCount(row.total)}</DataCell>
                <DataCell kind="number">{groupedCount(row.runs)}</DataCell>
                <DataCell kind="number">
                  {row.runs === 0 ? "—" : compactCount(Math.round(row.total / row.runs))}
                </DataCell>
              </DataLine>
            ))}
          </UsageDataTable>
        </SettingsRows>
      </Section>

      <Section label="Ask Arden">
        <SettingsRows>
          <SettingsSettingRow
            title="Review usage"
            control={
              <Button
                size="sm"
                disabled={report === null || report.days !== range}
                title="Ask Arden in a new Chat"
                onClick={() => {
                  if (report === null) return;
                  void askArden({
                    kind: "usage",
                    since: focusDay ?? report.since,
                    throughDay: focusDay ?? lastDay,
                    days: focusDay === null ? report.days : 1,
                    groupBy,
                    metric: "total"
                  });
                }}
              >
                Review usage
              </Button>
            }
          />
        </SettingsRows>
      </Section>
    </>
  );
}

function CompositionBar({ series, day }: { series: Series[]; day: string }) {
  const present = series
    .map((entry, index) => ({ entry, index, value: entry.rows.get(day)?.total ?? 0 }))
    .filter(({ value }) => value > 0);
  const total = present.reduce((acc, { value }) => acc + value, 0);
  if (total === 0) return <ChartNote>No usage recorded today.</ChartNote>;
  return (
    <Stack gap="md">
      <SegmentedMeter
        label="Tokens by model"
        segments={present.map(({ entry, index, value }) => ({
          key: entry.key,
          value,
          color: seriesColor(index),
          title: `${entry.label}, ${groupedCount(value)} tokens`
        }))}
      />
      <ChartLegend
        entries={present.map(({ entry, index, value }) => ({
          key: entry.key,
          label: entry.label,
          color: seriesColor(index),
          value: compactCount(value),
          share: share(value, total)
        }))}
      />
    </Stack>
  );
}

const stopIndex = (pct: number | null, stops: readonly (number | null)[]) =>
  pct === null
    ? stops.length - 1
    : stops.reduce<number>((at, stop, i) => (stop !== null && stop <= pct ? i : at), 0);

function WindowRow({ window, now }: { window: PlanWindow; now: number }): JSX.Element {
  const used = Math.min(100, Math.round(window.used_percent));
  const reach =
    window.pace.reaches_limit.kind === PLAN_LIMIT_REACHED.at ? window.pace.reaches_limit.at : null;
  const title = `${upperFirst(windowName(window))} limit`;
  return (
    <SettingsSettingRow
      title={title}
      detail={
        <>
          Resets {resetPhrase(window.resets_at, now)}
          {reach !== null && (
            <span className="text-warn">
              , at this pace, reaches your {window.pace.limit_percent}% limit{" "}
              {resetPhrase(reach, now)}
            </span>
          )}
        </>
      }
      control={
        <MeterField bar readout={used >= 100 ? "Used up" : `${used}% used`}>
          <Meter value={used} tone="level" role="meter" label={`${title} used`} />
        </MeterField>
      }
    />
  );
}

function PlanLimitsSection(): JSX.Element | null {
  const plan = usePlanLimitsStore((s) => s.report?.plans[0]);
  const planHint = usePlanLimitsStore((s) => {
    if (s.report === null)
      return s.reportFailed
        ? "Couldn’t read your plan. Arden tries again every minute."
        : "Reading your plan…";
    return "Connect Codex to see your plan.";
  });
  const settings = usePlanLimitsStore((s) => s.settings);
  const now = useTimeTicker(60_000);
  if (settings === null) return null;

  const arden = stopPercent(settings.arden_limit);
  const bg = stopPercent(effectiveBackgroundLimitWire(settings));
  const ownBg = stopPercent(settings.background_limit);
  const keepGoing =
    settings.keep_going.kind === KEEP_GOING.until && Date.parse(settings.keep_going.until) > now
      ? settings.keep_going.until
      : null;

  return (
    <Section
      label="Plan and credits"
      anchor="usage-limits"
      meta={
        plan?.plan.kind === PLAN_NAME.named
          ? `ChatGPT ${upperFirst(plan.plan.name)} through Codex`
          : undefined
      }
    >
      <SettingsRows>
        {plan === undefined ? (
          <SettingsSettingRow title="Plan" detail={planHint} control={null} />
        ) : (
          plan.windows.map((w) => <WindowRow key={w.window_seconds} window={w} now={now} />)
        )}
        {plan !== undefined && (
          <SettingsSettingRow
            title="Codex credits"
            control={<SettingsValue>{creditBalance(plan.credits)}</SettingsValue>}
          />
        )}
        {keepGoing !== null && arden !== null && (
          <SettingsSettingRow
            title={`Chats are going past ${arden}%`}
            detail={`Until ${resetPhrase(keepGoing, now)}`}
            control={
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  void updatePlanLimits([
                    { kind: LIMIT_SETTINGS_CHANGE.keepGoing, value: { kind: KEEP_GOING.off } }
                  ])
                }
              >
                Stop at {arden}%
              </Button>
            }
          />
        )}
        <SettingsSliderRow
          title="Arden stops at"
          value={stopIndex(arden, ARDEN_STOPS)}
          stops={ARDEN_STOPS.map((s) => (s === null ? "Never stop" : `${s}%`))}
          onChange={(i) => {
            const stop = ARDEN_STOPS[i];
            if (stop !== undefined) editPlanLimits({ arden_limit: planStop(stop) });
          }}
        />
        <SettingsSliderRow
          title="Background work pauses at"
          detail={bg !== ownBg ? `Follows the Arden limit (${bg}%)` : undefined}
          value={stopIndex(ownBg, BACKGROUND_STOPS)}
          stops={BACKGROUND_STOPS.map((s) => (s === null ? "Never pause" : `${s}%`))}
          onChange={(i) => {
            const stop = BACKGROUND_STOPS[i];
            if (stop !== undefined) editPlanLimits({ background_limit: planStop(stop) });
          }}
        />
      </SettingsRows>
    </Section>
  );
}
