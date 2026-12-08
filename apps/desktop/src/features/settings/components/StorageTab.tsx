import {
  RETENTION,
  STORAGE_CURRENT_SESSION,
  STORAGE_LIMIT,
  type RetentionPeriod,
  type StorageCategoryWire,
  type StorageCleanupActionWire,
  type StorageCleanupContextWire,
  type StorageCleanupPlanWire,
  type StorageOverviewWire,
  type StorageRetentionWire,
  type StorageSettingsWire,
  type StorageSpaceLimit
} from "@arden-hq/protocol/storage";
import { countOf, formatBytes } from "@arden-hq/std/count";
import { Fragment, useCallback, useMemo, useRef, useState, type Ref } from "react";
import { revealLocalPath } from "@/actions/localFiles";
import { fetchArchivedSessions } from "@/actions/session-archive";
import { refreshSessions } from "@/actions/session-roster";
import {
  executeStorageCleanupApi,
  getStorageBackfillsApi,
  getStorageFilesApi,
  getStorageOverviewApi,
  getStorageRetentionApi,
  getStorageSettingsApi,
  previewStorageCleanupApi,
  tidyStorageApi,
  updateStorageRetentionApi,
  updateStorageSettingsApi
} from "@/api/storage";
import { DataCell, DataLine, DataTable } from "@/components/layout/DataTable";
import { CardBlock, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { seriesColor } from "@/components/ui/charts/series";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { SegmentedMeter } from "@/components/ui/Meter";
import { MoreRow } from "@/components/ui/PanelRows";
import { StatusMark } from "@/components/ui/StatusMark";
import { useFold } from "@/components/ui/useFold";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSkeletonRows,
  SettingsSliderRow,
  SettingsSwitchRow
} from "@/features/settings/components/SettingsPage";
import { useQuery } from "@tanstack/react-query";
import { useAutosave } from "@/features/settings/lib/useAutosave";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { showNotice } from "@/lib/toast/toast";
import { useStore } from "@/stores";

const MAX_SPACE_ISSUE = "Enter at least 0.1 GB, or leave it empty for no limit.";
const STORAGE_COLUMNS = [
  { label: "What", kind: "text" },
  { label: "", kind: "text" },
  { label: "Size", kind: "number" },
  { label: "Share", kind: "number" },
  { label: "", kind: "action" }
] as const;
const RETENTION_RULES = [
  {
    key: "agent_trace",
    title: "Trim finished agent logs",
    detail: "Runs every hour",
    subTitle: "Keep logs for",
    max: 365
  },
  {
    key: "wiki_history",
    title: "Clean old wiki history",
    detail: "Runs every week",
    subTitle: "Keep history for",
    max: 730
  }
] as const;

const daysOf = (period: RetentionPeriod): number | null =>
  period.kind === RETENTION.days ? period.days : null;
const keptFor = (days: number | null): RetentionPeriod =>
  days === null ? { kind: RETENTION.forever } : { kind: RETENTION.days, days };

function parseMaxSpace(text: string): StorageSpaceLimit | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: STORAGE_LIMIT.unlimited };
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0.1 && value <= 1_000_000
    ? { kind: STORAGE_LIMIT.limited, gib: value }
    : undefined;
}

function actionLine(action: StorageCleanupActionWire): string {
  const prefix = action.kind === "delete_archived_session" ? "Archived chat" : "Unused chat";
  const suffix = action.agents > 0 ? ` with ${countOf(action.agents, "agent")}` : "";
  return `${prefix}${suffix}, ${formatBytes(action.size_bytes)}`;
}

function measuredLine(measuring: boolean, checkedAt: string | undefined, now: number): string {
  if (checkedAt === undefined) return measuring ? "Measuring…" : "";
  const at = new Date(checkedAt).getTime();
  let ago = "just now";
  if (!Number.isNaN(at)) {
    const mins = Math.floor(Math.max(0, now - at) / 60_000);
    if (mins >= 1 && mins < 60) ago = `${mins} min ago`;
    else if (mins >= 60 && mins < 1440) ago = `${countOf(Math.floor(mins / 60), "hour")} ago`;
    else if (mins >= 1440) ago = `${countOf(Math.floor(mins / 1440), "day")} ago`;
  }
  return measuring ? `Measuring… last measured ${ago}` : `Measured ${ago}`;
}

export function StorageTab(): React.JSX.Element {
  const openPanel = useStore((s) => s.openPanel);
  const filesSection = useRef<HTMLDivElement>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const pinnedSessionIds = useStore((s) => s.prefs.pinnedSessionIds);
  const reading = useQuery(
    {
      queryKey: ["storage"],
      queryFn: () => getStorageOverviewApi()
    },
    queryClient
  );
  const overview = reading.data;
  const measuring = reading.isFetching;
  const measureError = reading.error === null ? null : userErrorText(reading.error);
  const [now, setNow] = useState(() => Date.now());
  useVisibilityPoll(() => setNow(Date.now()), 30_000, { runNow: false });

  const [maxSpaceText, setMaxSpaceText] = useState<string | null>(null);
  const [maxSpaceIssue, setMaxSpaceIssue] = useState<string | null>(null);
  const [plan, setPlan] = useState<StorageCleanupPlanWire | null>(null);
  const cleanup = useMutationState();
  const tidyMutation = useMutationState();

  const { refetch: measure } = reading;
  const setOverview = useCallback(
    (next: StorageOverviewWire) => queryClient.setQueryData(["storage"], next),
    []
  );

  const policy = useAutosave<StorageSettingsWire>({
    load: getStorageSettingsApi,
    save: async (patch, stored) => {
      const next = await updateStorageSettingsApi({ ...stored, ...patch });
      setOverview(next);
      return next.settings;
    }
  });

  const cleanupContext = useMemo<StorageCleanupContextWire>(
    () => ({
      current_session:
        currentSessionId === null
          ? { kind: STORAGE_CURRENT_SESSION.none }
          : { kind: STORAGE_CURRENT_SESSION.session, session_id: currentSessionId },
      pinned_session_ids: pinnedSessionIds
    }),
    [currentSessionId, pinnedSessionIds]
  );
  if (useDepsChanged([cleanupContext])) setPlan(null);

  const categories = useMemo(
    () => [...(overview?.status.categories ?? [])].sort((a, b) => b.total_bytes - a.total_bytes),
    [overview?.status.categories]
  );

  const settings = policy.draft;
  const busy = cleanup.busy || policy.busy || tidyMutation.busy || measuring;
  const editPolicy = (patch: Partial<StorageSettingsWire>) => {
    policy.edit(patch);
    setPlan(null);
  };

  const editMaxSpace = (text: string) => {
    setMaxSpaceText(text);
    const parsed = parseMaxSpace(text);
    setMaxSpaceIssue(parsed === undefined ? MAX_SPACE_ISSUE : null);
    if (parsed !== undefined) editPolicy({ max_space: parsed });
  };

  const executeCleanup = async () => {
    if (!plan || cleanup.busy || policy.busy) return;
    await cleanup.run(
      async () => {
        const result = await executeStorageCleanupApi(plan, cleanupContext).catch(
          (cause: unknown) => {
            setPlan(null);
            throw cause;
          }
        );
        setOverview(result.overview);
        showNotice({
          title: `Deleted ${countOf(result.actions_completed, "chat")}`,
          detail: `${formatBytes(result.reclaimed_bytes)} less on disk.`
        });
        setPlan(null);
        await Promise.allSettled([refreshSessions(), fetchArchivedSessions()]);
      },
      () =>
        "Storage changed or a chat couldn’t be deleted. Some may already be gone. Preview again."
    );
  };

  const categoryAction = (id: StorageCategoryWire["id"]) => {
    if (id === "housekeeping") {
      return (
        <Button
          size="sm"
          variant="quiet"
          disabled={busy}
          aria-busy={tidyMutation.busy || undefined}
          onClick={() => {
            const before = overview?.status.total_bytes ?? 0;
            void tidyMutation.run(async () => {
              const next = await tidyStorageApi();
              setOverview(next);
              setPlan(null);
              const freed = before - next.status.total_bytes;
              showNotice({
                title:
                  freed > 0 ? `Freed ${formatBytes(freed)}` : "There’s no space to free right now"
              });
            });
          }}
        >
          {tidyMutation.busy ? "Tidying…" : "Tidy up"}
        </Button>
      );
    }
    const actionMap: Partial<
      Record<StorageCategoryWire["id"], { label: string; run: () => void }>
    > = {
      other: {
        label: "Inspect files",
        run: () => {
          const section = filesSection.current;
          if (!section) return;
          setFilesOpen(true);
          section.querySelector("button")?.focus();
          section.scrollIntoView({ block: "start" });
        }
      },
      chats: {
        label: "Manage chats",
        run: () => openPanel({ panel: "settings", tab: "archive", target: null })
      },
      skills: {
        label: "Manage skills",
        run: () => openPanel({ panel: "settings", tab: "skills", target: null })
      }
    };
    const entry = actionMap[id];
    return entry ? (
      <Button size="sm" variant="quiet" onClick={entry.run}>
        {entry.label}
      </Button>
    ) : null;
  };

  return (
    <>
      <SettingsPageAction>
        <Button
          size="md"
          variant="quiet"
          disabled={measuring}
          onClick={() => {
            setPlan(null);
            void measure();
          }}
        >
          Measure again
        </Button>
      </SettingsPageAction>

      <Section
        label="Space used"
        meta={measuredLine(measuring, overview?.status.checked_at, now)}
        anchor="storage-space"
      >
        {measureError !== null && overview === undefined ? (
          <SettingsError
            title="Couldn’t measure storage"
            message="Your cleanup rules below still work."
            onRetry={() => void measure()}
          />
        ) : (
          <SpaceUsed
            overview={overview}
            categories={categories}
            stale={measuring && overview !== undefined}
            action={categoryAction}
          />
        )}
      </Section>
      {tidyMutation.error && (
        <SettingsError title="Couldn’t tidy up" message={tidyMutation.error} />
      )}

      <Section
        label="Cleanup rules"
        foot="Never deleted: the open chat, pinned chats, and chats tied to a Space, Task, Automation or unfinished work."
      >
        {policy.status.kind === "unavailable" ? (
          <SettingsError
            title="Couldn’t load your cleanup rules"
            message={policy.status.error}
            onRetry={policy.reload}
          />
        ) : (
          <SettingsRows>
            <SettingsSettingRow
              title="Cleanup space limit"
              control={
                settings === null ? (
                  <SettingsSkeleton width={110} />
                ) : (
                  <>
                    <Input
                      size="sm"
                      aria-label="Cleanup space limit in GB"
                      width="narrow"
                      inputMode="decimal"
                      value={
                        maxSpaceText ??
                        (settings.max_space.kind === STORAGE_LIMIT.limited
                          ? String(settings.max_space.gib)
                          : "")
                      }
                      error={maxSpaceIssue}
                      onChange={(e) => editMaxSpace(e.target.value)}
                    />
                    <Text as="span" size="detail" tone="muted">
                      GB
                    </Text>
                  </>
                )
              }
            />
            <SettingsSliderRow
              title="Newest chats kept"
              value={settings?.minimum_current_sessions ?? null}
              min={1}
              max={1_000}
              unit={{ spelled: "chats", one: "chat" }}
              onChange={(minimum_current_sessions) => editPolicy({ minimum_current_sessions })}
            />
            <SettingsSwitchRow
              title="Delete archived chats"
              checked={settings?.allow_archived_session_deletion ?? null}
              onChange={(allow_archived_session_deletion) =>
                editPolicy({ allow_archived_session_deletion })
              }
            />
            <SettingsSwitchRow
              title="Delete unused chats"
              checked={settings?.allow_inactive_session_deletion ?? null}
              onChange={(allow_inactive_session_deletion) =>
                editPolicy({ allow_inactive_session_deletion })
              }
            />
            {settings?.allow_inactive_session_deletion && (
              <SettingsSliderRow
                sub
                title="Unused for"
                value={settings.inactive_session_days}
                min={1}
                max={365}
                unit={{ spelled: "days", one: "day" }}
                onChange={(inactive_session_days) => editPolicy({ inactive_session_days })}
              />
            )}
          </SettingsRows>
        )}
      </Section>
      {policy.saveError && (
        <SettingsError
          title="Couldn’t save your cleanup rules"
          message={policy.saveError}
          onRetry={policy.retry}
        />
      )}

      <Section
        label="Clean up now"
        meta={
          plan && plan.actions.length > 0
            ? `${countOf(plan.actions.length, "chat")} selected`
            : undefined
        }
      >
        <Stack gap="md">
          <SettingsRows>
            {plan === null ? (
              <SettingsSettingRow
                title="Preview cleanup"
                control={
                  <Button
                    size="sm"
                    disabled={busy || settings === null}
                    onClick={() =>
                      void cleanup.run(async () => {
                        try {
                          setPlan(await previewStorageCleanupApi(cleanupContext));
                        } catch (cause) {
                          setPlan(null);
                          throw cause;
                        }
                      })
                    }
                  >
                    {cleanup.busy ? "Checking…" : "Preview"}
                  </Button>
                }
              />
            ) : (
              <CleanupPlan
                plan={plan}
                busy={busy}
                cleaning={cleanup.busy}
                onCancel={() => setPlan(null)}
                onDelete={() => void executeCleanup()}
              />
            )}
          </SettingsRows>
          {cleanup.error && <SettingsError title="Cleanup stopped" message={cleanup.error} />}
        </Stack>
      </Section>

      <StorageRetentionSettings />
      <StorageFilesSection ref={filesSection} open={filesOpen} onOpenChange={setFilesOpen} />
    </>
  );
}

function CleanupPlan({
  plan,
  busy,
  cleaning,
  onCancel,
  onDelete
}: {
  plan: StorageCleanupPlanWire;
  busy: boolean;
  cleaning: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const count = plan.actions.length;
  const chats = countOf(count, "chat");
  const blockers = plan.blockers.join(" ");
  const lead =
    count === 0 ? "Nothing matches your cleanup rules." : "These chats match your rules.";
  return (
    <>
      {plan.actions.map((action) => (
        <SettingsDataRow
          key={`${action.kind}:${action.resource_id}`}
          columns="skill"
          title={action.name}
          sub={actionLine(action)}
        />
      ))}
      <SettingsSettingRow
        title=""
        detail={blockers ? `${lead} ${blockers}` : lead}
        control={
          <>
            <Button size="sm" variant="quiet" disabled={cleaning} onClick={onCancel}>
              Cancel
            </Button>
            {count > 0 && (
              <ConfirmAction
                label={`Delete ${chats} for good`}
                description="Also removes each chat’s instruction, permission and decision history. This can’t be undone."
                confirmLabel="Delete chats"
                triggerVariant="secondary"
                triggerSize="sm"
                disabled={busy}
                busy={cleaning}
                onConfirm={onDelete}
              >
                {cleaning ? "Deleting…" : `Delete ${chats}`}
              </ConfirmAction>
            )}
          </>
        }
      />
    </>
  );
}

function SpaceUsed({
  overview,
  categories,
  stale,
  action
}: {
  overview: StorageOverviewWire | undefined;
  categories: ReadonlyArray<StorageCategoryWire>;
  stale: boolean;
  action: (id: StorageCategoryWire["id"]) => React.ReactNode;
}) {
  const [backfill, setBackfill] = useState<string | undefined>(undefined);
  usePollLoop(
    (signal) => () =>
      getStorageBackfillsApi().then(
        ({ backfills }) => {
          if (signal.aborted) return null;
          const running = backfills.filter((b) => !b.finished);
          let next: string | undefined;
          if (running.length > 0) {
            const done = running.reduce((s, b) => s + b.converted, 0);
            const all = running.reduce((s, b) => s + b.converted + b.remaining, 0);
            next =
              all === 0
                ? "Finishing a data update"
                : `Finishing a data update, ${Math.min(99, Math.floor((100 * done) / all))}%`;
          }
          setBackfill(next);
          return next === undefined ? null : 5_000;
        },
        () => null
      )
  );

  const total = overview?.status.total_bytes ?? 0;
  const budget = overview?.status.budget;
  return (
    <SettingsRows>
      <CardBlock kind="summary">
        {overview === undefined ? (
          <SettingsSkeleton width={90} />
        ) : (
          <>
            <Text as="span" size="figure" tone="ink">
              {formatBytes(total)}
            </Text>
            {backfill !== undefined && (
              <StatusMark kind="word" live>
                {backfill}
              </StatusMark>
            )}
            {budget?.kind === STORAGE_LIMIT.limited && budget.over_budget_bytes > 0 && (
              <StatusMark kind="word" tone="warn">
                {formatBytes(budget.over_budget_bytes)} over your {formatBytes(budget.max_bytes)}{" "}
                limit
              </StatusMark>
            )}
          </>
        )}
      </CardBlock>
      <CardBlock kind="meter">
        {overview === undefined ? (
          <SegmentedMeter segments={[]} loading />
        ) : (
          <SegmentedMeter
            label="Storage by kind"
            segments={categories
              .filter((c) => c.total_bytes > 0)
              .map((c) => ({
                key: c.id,
                value: c.total_bytes,
                color: seriesColor(categories.indexOf(c)),
                title: `${c.label}, ${formatBytes(c.total_bytes)}`
              }))}
          />
        )}
      </CardBlock>
      <DataTable ruled stale={stale} label="Storage by kind" columns={STORAGE_COLUMNS}>
        {overview === undefined
          ? [0, 1, 2, 3].map((i) => (
              <DataLine key={i}>
                <DataCell>
                  <SettingsSkeleton width={110} />
                </DataCell>
                <DataCell>
                  <SettingsSkeleton width={90} />
                </DataCell>
                <DataCell kind="number">
                  <SettingsSkeleton width={48} />
                </DataCell>
                <DataCell kind="number" />
                <DataCell kind="action" />
              </DataLine>
            ))
          : categories.map((c, i) => (
              <DataLine key={c.id}>
                <DataCell>
                  <span title={c.description}>
                    <ChartKey color={seriesColor(i)}>{c.label}</ChartKey>
                  </span>
                </DataCell>
                <DataCell kind="detail">{c.detail}</DataCell>
                <DataCell kind="number">{formatBytes(c.total_bytes)}</DataCell>
                <DataCell kind="share">
                  {total === 0 ? "0%" : `${Math.round((c.total_bytes / total) * 100)}%`}
                </DataCell>
                <DataCell kind="action">{action(c.id)}</DataCell>
              </DataLine>
            ))}
      </DataTable>
    </SettingsRows>
  );
}

function StorageRetentionSettings() {
  const retention = useAutosave<StorageRetentionWire>({
    load: getStorageRetentionApi,
    save: (patch, stored) => updateStorageRetentionApi({ ...stored, ...patch })
  });
  const [pending, setPending] = useState<Partial<StorageRetentionWire> | null>(null);
  const draft = retention.draft;
  const view: StorageRetentionWire | null = draft === null ? null : { ...draft, ...pending };

  const edit = (patch: Partial<StorageRetentionWire>) => {
    if (draft === null) return;
    const trims = (Object.keys(patch) as Array<keyof StorageRetentionWire>).some((k) => {
      const nextDays = daysOf(patch[k] ?? draft[k]);
      const prevDays = daysOf(draft[k]);
      return nextDays !== null && (prevDays === null || nextDays < prevDays);
    });
    if (trims) {
      setPending({ ...pending, ...patch });
      return;
    }
    const rest =
      pending === null
        ? null
        : (Object.fromEntries(
            Object.entries(pending).filter(([k]) => !(k in patch))
          ) as Partial<StorageRetentionWire>);
    setPending(rest !== null && Object.keys(rest).length > 0 ? rest : null);
    retention.edit(patch);
  };

  if (retention.status.kind === "unavailable") {
    return (
      <Section label="Automatic tidying" anchor="storage-tidying">
        <SettingsError
          title="Couldn’t load automatic tidying"
          message={retention.status.error}
          onRetry={retention.reload}
        />
      </Section>
    );
  }

  const enabled =
    view !== null && (daysOf(view.agent_trace) !== null || daysOf(view.wiki_history) !== null);
  let meta: "On" | "Off" | undefined;
  if (view !== null) meta = enabled ? "On" : "Off";

  return (
    <Section label="Automatic tidying" meta={meta} anchor="storage-tidying">
      <Stack gap="md">
        <SettingsRows>
          {RETENTION_RULES.map((rule) => {
            const days = view === null ? null : daysOf(view[rule.key]);
            return (
              <Fragment key={rule.key}>
                <SettingsSwitchRow
                  title={rule.title}
                  detail={rule.detail}
                  checked={view === null ? null : days !== null}
                  onChange={(on) => edit({ [rule.key]: keptFor(on ? 30 : null) })}
                />
                {days !== null && (
                  <SettingsSliderRow
                    sub
                    title={rule.subTitle}
                    value={days}
                    min={1}
                    max={rule.max}
                    unit={{ spelled: "days", one: "day" }}
                    onChange={(d) => edit({ [rule.key]: keptFor(d) })}
                  />
                )}
              </Fragment>
            );
          })}
          {pending !== null && (
            <SettingsSettingRow
              title="Apply to existing data"
              control={
                <>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={retention.busy}
                    onClick={() => setPending(null)}
                  >
                    Discard
                  </Button>
                  <ConfirmAction
                    label="Apply tidying"
                    description="Trims existing data older than this now. It can’t be brought back."
                    confirmLabel="Apply"
                    triggerVariant="secondary"
                    triggerSize="sm"
                    disabled={retention.busy}
                    onConfirm={() => {
                      retention.edit(pending);
                      setPending(null);
                    }}
                  >
                    Apply
                  </ConfirmAction>
                </>
              }
            />
          )}
        </SettingsRows>
        {retention.saveError && (
          <SettingsError
            title="Couldn’t update automatic tidying"
            message={retention.saveError}
            onRetry={retention.retry}
          />
        )}
      </Stack>
    </Section>
  );
}

function StorageFilesSection({
  open,
  onOpenChange,
  ref
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const read = useQuery(
    {
      queryKey: ["storage-files"],
      queryFn: getStorageFilesApi
    },
    queryClient
  );
  const inventory = read.data;
  const readError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const reveal = useMutationState();
  const files = inventory?.files ?? [];
  const fold = useFold(files);

  return (
    <Section
      ref={ref}
      label="Files Arden doesn’t manage"
      meta={inventory === undefined ? undefined : countOf(files.length, "file")}
      fold={{ open, onOpenChange }}
    >
      {readError !== null && (
        <SettingsError
          title="Couldn’t list the files"
          message={readError}
          onRetry={() => void read.refetch()}
        />
      )}
      {reveal.error !== null && (
        <SettingsError title="Couldn’t show the file" message={reveal.error} />
      )}
      {inventory === undefined && readError === null && (
        <SettingsSkeletonRows columns="file" title={160} sub={280} cell={48} />
      )}
      {inventory !== undefined && files.length === 0 && <SettingsEmpty title="No other files" />}
      {fold.shown.length > 0 && (
        <SettingsRows>
          {fold.shown.map((file) => (
            <SettingsDataRow
              key={file.id}
              columns="file"
              title={file.name}
              sub={`${file.memberCount > 1 ? `${file.memberCount} related files. ` : ""}${file.management.reason}`}
              cell={formatBytes(file.sizeBytes)}
              end={
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={reveal.busy}
                  onClick={() =>
                    void reveal.run(async () => {
                      if (!(await revealLocalPath(file.path)))
                        throw new Error("Finder couldn’t show it. It may have moved.");
                    })
                  }
                >
                  Show in Finder
                </Button>
              }
            />
          ))}
          {fold.hidden > 0 && <MoreRow hidden={fold.hidden} onShow={fold.unfold} />}
        </SettingsRows>
      )}
    </Section>
  );
}
