import { DataCell, DataLine, DataTable } from "@/components/layout/DataTable";
import type { SessionType } from "@arden-hq/protocol";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { USAGE_SPACE, type UsageDailyCell, type UsageReport } from "@arden-hq/protocol/runs";
import { nameText } from "@arden-hq/protocol/sessions";
import { PlanLimitsSection } from "@/features/settings/components/PlanLimitsSection";
import { useMemo, useState } from "react";

import { askArden, navigateToSession } from "@/actions/navigation";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { useStore } from "@/stores";
import { getUsageReportApi } from "@/api/usage";
import { useCachedRead } from "@/hooks/useCachedRead";
import { createReadCache } from "@/lib/data/readCache";
import { Button } from "@/components/ui/Button";
import { createTabs } from "@/components/ui/Tabs";
import { Section, Stack } from "@/components/layout/Layout";
import {
  SettingsError,
  SettingsFigures,
  SettingsSettingRow,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { seriesColor } from "@/components/ui/charts/series";
import {
  addRow,
  buildSeries,
  longDay,
  metricOf,
  scopedRow,
  share,
  windowDays,
  zeroRow,
  type GroupBy,
  type RangeDays
} from "@/features/settings/lib/usageSeries";
import { CompositionBar, StackedChart } from "./UsageCharts";
import { compactCount, groupedCount } from "@arden-hq/std/count";
import { MODEL_CALL_KIND, USAGE_DAILY_CELL_ORIGIN } from "@/lib/protocolValues/runs";

const RANGES: ReadonlyArray<{ days: RangeDays; label: string }> = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" }
];
type RangeKey = `${RangeDays}`;
const RANGE_BY_KEY: Record<RangeKey, RangeDays> = { "1": 1, "7": 7, "30": 30 };
const rangeKey = (days: RangeDays): RangeKey => `${days}`;
const RangeTabs = createTabs<RangeKey>();

const GROUPS: ReadonlyArray<{ id: GroupBy; label: string }> = [
  { id: "source", label: "Source" },
  { id: "model", label: "Model" },
  { id: "kind", label: "Kind" }
];
const GroupTabs = createTabs<GroupBy>();

const usageCache = createReadCache<{ readonly range: RangeDays; readonly report: UsageReport }>();
const readUsage = async (range: RangeDays) => ({ range, report: await getUsageReportApi(range) });

interface BackgroundRow {
  readonly spaceId: string | null;
  readonly name: string;
  readonly total: number;
  readonly runs: number;
}

function backgroundWork(daily: ReadonlyArray<UsageDailyCell>): BackgroundRow[] {
  const byPlace = new Map<string, BackgroundRow>();
  for (const cell of daily) {
    if (cell.origin !== USAGE_DAILY_CELL_ORIGIN.automation || cell.kind !== MODEL_CALL_KIND.chat)
      continue;
    const name = cell.space.kind === USAGE_SPACE.space ? cell.space.name : "Outside Spaces";
    const current = byPlace.get(name) ?? {
      spaceId: cell.space.kind === USAGE_SPACE.space ? cell.space.space_id : null,
      name,
      total: 0,
      runs: 0
    };
    byPlace.set(name, {
      spaceId: current.spaceId,
      name,
      total: current.total + cell.total,
      runs: current.runs + cell.runs
    });
  }
  return [...byPlace.values()].sort((left, right) => right.total - left.total);
}

const SESSION_TYPE_LABEL: Record<SessionType, string> = {
  chat: "Chat",
  channel: "Automation",
  agent: "Agent"
};

export function UsageTab(): React.JSX.Element {
  const closePanel = useStore((state) => state.closePanel);
  const [range, setRange] = useState<RangeDays>(() => usageCache.get()?.range ?? 7);
  const [groupBy, setGroupBy] = useState<GroupBy>("source");
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const usage = useCachedRead(range, readUsage, { cache: usageCache });
  const report = usage.value?.report ?? null;
  const error = usage.error?.message ?? null;

  const series = useMemo(
    () => (report === null ? [] : buildSeries(report.daily, groupBy)),
    [report, groupBy]
  );
  const days = useMemo(
    () => (report === null ? [] : windowDays(report.since, report.days)),
    [report]
  );
  const background = useMemo(() => (report === null ? [] : backgroundWork(report.daily)), [report]);

  if (error !== null && report === null) {
    return (
      <SettingsError
        title="Couldn’t read usage"
        message={error}
        onRetry={() => void usage.refresh()}
      />
    );
  }

  const totals = series.reduce((acc, entry) => addRow(acc, scopedRow(entry, focusDay)), zeroRow());
  const scopedTotal = series.reduce(
    (acc, entry) => acc + metricOf(scopedRow(entry, focusDay), "total"),
    0
  );
  const lastDay = days[days.length - 1] ?? report?.since ?? "";
  const loading = report === null;
  const skeleton = <SettingsSkeleton width={70} />;
  const input = totals.total - totals.output;

  return (
    <>
      <PlanLimitsSection />
      <SettingsFigures
        figures={[
          {
            label: "Total tokens",
            value: loading ? skeleton : compactCount(totals.total),
            sub: loading ? "" : windowLabel(report.since, lastDay, range)
          },
          {
            label: "Not from cache",
            value: loading ? skeleton : compactCount(totals.total - totals.cacheRead),
            sub: loading ? "" : `${compactCount(totals.output)} of it output`
          },
          {
            label: "From cache",
            value: loading
              ? skeleton
              : `${input === 0 ? 0 : Math.round((totals.cacheRead / input) * 100)}%`,
            sub: loading ? "" : `${compactCount(totals.cacheRead)} of input`
          },
          {
            label: "Runs",
            value: loading ? skeleton : groupedCount(totals.runs),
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
              <RangeTabs.Tabs
                variant="pill"
                label="Usage window"
                value={rangeKey(range)}
                onChange={(key) => {
                  setRange(RANGE_BY_KEY[key]);
                  setFocusDay(null);
                  setPickedKey(null);
                }}
              >
                {RANGES.map((entry) => (
                  <RangeTabs.Tab key={entry.days} value={rangeKey(entry.days)}>
                    {entry.label}
                  </RangeTabs.Tab>
                ))}
              </RangeTabs.Tabs>
              <GroupTabs.Tabs
                variant="pill"
                label="Usage grouping"
                value={groupBy}
                onChange={(value) => {
                  setGroupBy(value);
                  setPickedKey(null);
                }}
              >
                {GROUPS.map((entry) => (
                  <GroupTabs.Tab key={entry.id} value={entry.id}>
                    {entry.label}
                  </GroupTabs.Tab>
                ))}
              </GroupTabs.Tabs>
            </Stack>
          )
        }}
      >
        <SettingsRows>
          {!loading && range === 1 && (
            <div key={groupBy} className="usage-compo">
              <CompositionBar series={series} day={lastDay} metric="total" />
            </div>
          )}
          {!loading && range !== 1 && (
            <StackedChart
              key={`${range}:${groupBy}`}
              series={series}
              days={days}
              metric="total"
              focusDay={focusDay}
              pickedKey={pickedKey}
              onToggleFocus={(day) => setFocusDay((current) => (current === day ? null : day))}
            />
          )}
          <DataTable
            ruled
            label="Usage by day"
            columns={[
              { label: GROUPS.find((entry) => entry.id === groupBy)?.label ?? "", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Share", kind: "number" }
            ]}
          >
            {loading &&
              [0, 1, 2].map((index) => (
                <DataLine key={index}>
                  <DataCell>
                    <SettingsSkeleton width={140} />
                  </DataCell>
                  <DataCell kind="number">
                    <SettingsSkeleton width={40} />
                  </DataCell>
                  <DataCell kind="number" />
                </DataLine>
              ))}
            {series.map((entry, index) => {
              const value = metricOf(scopedRow(entry, focusDay), "total");
              const picked = pickedKey === entry.key;
              const toggle = () =>
                setPickedKey((current) => (current === entry.key ? null : entry.key));
              return (
                <DataLine
                  key={entry.key}
                  pressed={picked}
                  label={`Show only ${entry.label}`}
                  onPress={toggle}
                >
                  <DataCell>
                    <ChartKey color={seriesColor(index)}>{entry.label}</ChartKey>
                  </DataCell>
                  <DataCell kind="number">{compactCount(value)}</DataCell>
                  <DataCell kind="share">{share(value, scopedTotal)}</DataCell>
                </DataLine>
              );
            })}
          </DataTable>
        </SettingsRows>
      </Section>

      <Section label="Top chats">
        <SettingsRows>
          <DataTable
            ruled
            label="Top chats by usage"
            columns={[
              { label: "Chat", kind: "text" },
              { label: "Where", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Runs", kind: "number" }
            ]}
          >
            {loading && (
              <DataLine>
                <DataCell>
                  <SettingsSkeleton width={140} />
                </DataCell>
                <DataCell />
                <DataCell kind="number">
                  <SettingsSkeleton width={40} />
                </DataCell>
                <DataCell kind="number" />
              </DataLine>
            )}
            {!loading && report.top_sessions.length === 0 && (
              <DataLine>
                <DataCell span={4}>No chats used tokens in this period.</DataCell>
              </DataLine>
            )}
            {report?.top_sessions.map((row) => {
              const open = () => {
                closePanel("settings");
                void navigateToSession(row.session_id);
              };
              return (
                <DataLine
                  key={row.session_id}
                  label={`Open ${nameText(row.name) ?? "Untitled"}`}
                  onPress={open}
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
              );
            })}
          </DataTable>
        </SettingsRows>
      </Section>

      <Section label="Background work">
        <SettingsRows>
          <DataTable
            ruled
            label="Background work usage"
            columns={[
              { label: "Where it reports", kind: "text" },
              { label: "Tokens", kind: "number" },
              { label: "Runs", kind: "number" },
              { label: "Per run", kind: "number" }
            ]}
          >
            {loading && (
              <DataLine>
                <DataCell>
                  <SettingsSkeleton width={140} />
                </DataCell>
                <DataCell kind="number">
                  <SettingsSkeleton width={40} />
                </DataCell>
                <DataCell kind="number" />
                <DataCell kind="number" />
              </DataLine>
            )}
            {!loading && background.length === 0 && (
              <DataLine>
                <DataCell span={4}>No background work recorded for this period.</DataCell>
              </DataLine>
            )}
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
          </DataTable>
        </SettingsRows>
      </Section>

      <Section label="Ask Arden">
        <SettingsRows>
          <SettingsSettingRow
            title="Review usage"
            control={
              <Button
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

function windowLabel(since: string, through: string, range: RangeDays): string {
  const day = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
      day: "numeric",
      month: "short",
      timeZone: "UTC"
    });
  return range === 1 ? longDay(through) : `${day(since)} – ${day(through)}`;
}
