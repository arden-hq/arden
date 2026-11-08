import { SettingsRows } from "@/components/layout/SettingsRows";
import type {
  StorageCategory,
  StorageCleanupAction,
  StorageCleanupContext,
  StorageCleanupPlan,
  StorageOverview,
  StorageSettings
} from "@arden-hq/protocol/storage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { SegmentedMeter } from "@/components/ui/Meter";
import { useBackfillLine } from "./useBackfillLine";

import { fetchArchivedSessions, refreshSessions } from "@/actions/sessions";
import {
  executeStorageCleanupApi,
  getStorageOverviewApi,
  previewStorageCleanupApi,
  tidyStorageApi,
  updateStorageSettingsApi
} from "@/api/storage";
import { RefreshCw } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { Slider, SliderSkeleton } from "@/components/ui/Slider";
import { SwitchControl } from "@/components/ui/SwitchControl";
import {
  SettingsDataRow,
  SettingsError,
  SettingsTable,
  SettingsPageAction,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSubRow
} from "@/features/settings/components/SettingsPage";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { seriesColor } from "@/components/ui/charts/series";
import { useAutosave } from "@/features/settings/lib/useAutosave";
import { createReadCache } from "@/lib/data/readCache";
import { userErrorText } from "@/lib/format/userErrorText";
import { showNotice } from "@/lib/toast/toast";
import { useMutationState } from "@/hooks/useMutationState";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useStore } from "@/stores";

import { StatusMark } from "@/components/ui/StatusMark";
import { StorageFilesSection } from "./StorageFilesSection";
import { StorageRetentionSettings } from "./StorageRetentionSettings";
import { countOf, formatBytes, listWords } from "@arden-hq/std/count";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { CardBlock, Stack, Section } from "@/components/layout/Layout";

const MAX_SPACE_ISSUE = "Enter at least 0.1 GB, or leave it empty for no limit.";

const parseMaxSpace = (text: string): number | null | undefined => {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0.1 && value <= 1_000_000 ? value : undefined;
};

const MAX_DAYS = 365;
const MAX_KEPT_CHATS = 1_000;

const storageCache = createReadCache<StorageOverview>();

const goesWith = (action: StorageCleanupAction): string => {
  const parts = [
    ...(action.agents > 0 ? [countOf(action.agents, "agent")] : []),
    ...(action.sideChats > 0 ? [countOf(action.sideChats, "side chat")] : [])
  ];
  return parts.length === 0 ? "" : ` with ${listWords(parts)}`;
};

const actionLine = (action: StorageCleanupAction): string => {
  switch (action.kind) {
    case "delete_archived_session":
      return `Archived chat${goesWith(action)}, ${formatBytes(action.sizeBytes)}`;
    case "delete_inactive_session":
      return `Unused chat${goesWith(action)}, ${formatBytes(action.sizeBytes)}`;
  }
};

export function StorageTab() {
  const openPanel = useStore((state) => state.openPanel);
  const filesSection = useRef<HTMLDivElement>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const currentSessionId = useStore((state) => state.currentSessionId);
  const pinnedSessionIds = useStore((state) => state.prefs.pinnedSessionIds);
  const [overview, setOverviewState] = useState<StorageOverview | undefined>(() =>
    storageCache.get()
  );
  const [measuring, setMeasuring] = useState(true);
  const { error: measureError, fail: setMeasureError } = useMutationState();
  const now = useNow();
  const [maxSpaceText, setMaxSpaceText] = useState<string | null>(null);
  const [maxSpaceIssue, setMaxSpaceIssue] = useState<string | null>(null);
  const [plan, setPlan] = useState<StorageCleanupPlan | null>(null);
  const cleanup = useMutationState();
  const { busy: cleanupBusy, error: cleanupError } = cleanup;
  const tidyMutation = useMutationState();

  const setOverview = useCallback((next: StorageOverview) => {
    storageCache.set(next);
    setOverviewState(next);
  }, []);

  const measure = useCallback(async (): Promise<StorageOverview> => {
    setMeasuring(true);
    setMeasureError(null);
    return attempt(() => getStorageOverviewApi())
      .then((next) => {
        setOverview(next);
        return next;
      })
      .catch((cause: unknown) => {
        setMeasureError(userErrorText(cause));
        throw cause;
      })
      .finally(() => setMeasuring(false));
  }, [setOverview, setMeasureError]);

  const policy = useAutosave<StorageSettings>({
    load: async () => (await measure()).settings,
    save: async (patch, stored) => {
      const next = await updateStorageSettingsApi({ ...stored, ...patch });
      setOverview(next);
      return next.settings;
    }
  });

  const cleanupContext = useMemo<StorageCleanupContext>(
    () => ({ currentSessionId, pinnedSessionIds }),
    [currentSessionId, pinnedSessionIds]
  );
  const contextChanged = useDepsChanged([cleanupContext]);
  if (contextChanged) setPlan(null);

  const categories = useMemo(
    () =>
      [...(overview?.status.categories ?? [])].sort(
        (left, right) => right.totalBytes - left.totalBytes
      ),
    [overview?.status.categories]
  );

  const settings = policy.draft;
  const busy = cleanupBusy || policy.busy || tidyMutation.busy || measuring;

  const editPolicy = (patch: Partial<StorageSettings>) => {
    policy.edit(patch);
    setPlan(null);
  };

  const editMaxSpace = (text: string) => {
    setMaxSpaceText(text);
    const parsed = parseMaxSpace(text);
    if (parsed === undefined) {
      setMaxSpaceIssue(MAX_SPACE_ISSUE);
      return;
    }
    setMaxSpaceIssue(null);
    editPolicy({ maxSpaceGiB: parsed });
  };

  const previewCleanup = async () => {
    await cleanup.run(async () => {
      try {
        setPlan(await previewStorageCleanupApi(cleanupContext));
      } catch (cause) {
        setPlan(null);
        throw cause;
      }
    });
  };

  const executeCleanup = async () => {
    if (!plan || cleanupBusy || policy.busy) return;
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
          title: `Deleted ${result.actionsCompleted} ${result.actionsCompleted === 1 ? "chat" : "chats"}`,
          detail: `${formatBytes(result.reclaimedBytes)} less on disk.`
        });
        setPlan(null);
        await Promise.allSettled([refreshSessions(), fetchArchivedSessions()]);
      },
      () =>
        "Storage changed or a chat couldn’t be deleted. Some may already be gone. Preview again."
    );
  };

  const tidy = () => {
    const before = overview?.status.totalBytes ?? 0;
    void tidyMutation.run(async () => {
      const next = await tidyStorageApi();
      setOverview(next);
      setPlan(null);
      const freed = before - next.status.totalBytes;
      showNotice({
        title: freed > 0 ? `Freed ${formatBytes(freed)}` : "There’s no space to free right now"
      });
    });
  };

  const openFiles = () => {
    const section = filesSection.current;
    if (!section) return;
    setFilesOpen(true);
    section.querySelector("button")?.focus();
    section.scrollIntoView({ block: "start" });
  };

  const categoryAction = (id: StorageCategory["id"]) => {
    switch (id) {
      case "other":
        return (
          <Button size="sm" variant="quiet" onClick={openFiles}>
            Inspect files
          </Button>
        );
      case "chats":
        return (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => openPanel({ panel: "settings", tab: "archive" })}
          >
            Manage chats
          </Button>
        );
      case "skills":
        return (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => openPanel({ panel: "settings", tab: "skills" })}
          >
            Manage skills
          </Button>
        );
      case "housekeeping":
        return (
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            aria-busy={tidyMutation.busy || undefined}
            onClick={tidy}
          >
            {tidyMutation.busy ? "Tidying…" : "Tidy up"}
          </Button>
        );
      case "channels":
      case "agents":
      case "knowledge":
        return null;
    }
  };

  const retryMeasure = () => {
    if (policy.status.kind === "unavailable") policy.reload();
    else void measure().catch(() => undefined);
  };

  return (
    <>
      <SettingsPageAction>
        <Button
          size="md"
          variant="quiet"
          leadingIcon={RefreshCw}
          disabled={measuring}
          onClick={() => {
            setPlan(null);
            retryMeasure();
          }}
        >
          Measure again
        </Button>
      </SettingsPageAction>

      <Section
        label="Space used"
        meta={measuredLine({ measuring, checkedAt: overview?.status.checkedAt, now })}
      >
        {measureError !== null && overview === undefined ? (
          <SettingsError
            title="Couldn’t measure storage"
            message="Your cleanup rules below still work."
            onRetry={retryMeasure}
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
                      aria-label="Cleanup space limit in GB"
                      className="settings-field"
                      data-width="narrow"
                      inputMode="decimal"
                      value={
                        maxSpaceText ??
                        (settings.maxSpaceGiB === null ? "" : String(settings.maxSpaceGiB))
                      }
                      error={maxSpaceIssue}
                      onChange={(event) => editMaxSpace(event.target.value)}
                    />
                    <span className="settings-unit">GB</span>
                  </>
                )
              }
            />
            <SettingsSettingRow
              title="Newest chats kept"
              control={
                settings === null ? (
                  <SliderSkeleton />
                ) : (
                  <Slider
                    label="Newest chats kept"
                    value={settings.minimumCurrentSessions}
                    min={1}
                    max={MAX_KEPT_CHATS}
                    unit={{ spelled: "chats", one: "chat" }}
                    onChange={(minimumCurrentSessions) => editPolicy({ minimumCurrentSessions })}
                  />
                )
              }
            />
            <SettingsSettingRow
              title="Delete archived chats"
              control={
                settings === null ? (
                  <SettingsSkeleton width={32} />
                ) : (
                  <SwitchControl
                    checked={settings.allowArchivedSessionDeletion}
                    onChange={(allowArchivedSessionDeletion) =>
                      editPolicy({ allowArchivedSessionDeletion })
                    }
                    aria-label="Delete archived chats"
                  />
                )
              }
            />
            <SettingsSettingRow
              title="Delete unused chats"
              control={
                settings === null ? (
                  <SettingsSkeleton width={32} />
                ) : (
                  <SwitchControl
                    checked={settings.allowInactiveSessionDeletion}
                    onChange={(allowInactiveSessionDeletion) =>
                      editPolicy({ allowInactiveSessionDeletion })
                    }
                    aria-label="Delete unused chats"
                  />
                )
              }
            />
            {settings?.allowInactiveSessionDeletion && (
              <SettingsSubRow
                title="Unused for"
                control={
                  <Slider
                    label="Unused for"
                    value={settings.inactiveSessionDays}
                    min={1}
                    max={MAX_DAYS}
                    unit={{ spelled: "days", one: "day" }}
                    onChange={(inactiveSessionDays) => editPolicy({ inactiveSessionDays })}
                  />
                }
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
            ? `${plan.actions.length} ${plan.actions.length === 1 ? "chat" : "chats"} selected`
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
                    disabled={busy || settings === null}
                    onClick={() => void previewCleanup()}
                  >
                    {cleanupBusy ? "Checking…" : "Preview"}
                  </Button>
                }
              />
            ) : (
              <CleanupPlan
                plan={plan}
                busy={busy}
                cleaning={cleanupBusy}
                onCancel={() => setPlan(null)}
                onDelete={() => void executeCleanup()}
              />
            )}
          </SettingsRows>
          {cleanupError && <SettingsError title="Cleanup stopped" message={cleanupError} />}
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
  plan: StorageCleanupPlan;
  busy: boolean;
  cleaning: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const count = plan.actions.length;
  const chats = `${count} ${count === 1 ? "chat" : "chats"}`;
  const blockers = plan.blockers.join(" ");
  return (
    <>
      {plan.actions.map((action) => (
        <SettingsDataRow
          key={`${action.kind}:${action.resourceId}`}
          columns="skill"
          title={action.name}
          sub={actionLine(action)}
        />
      ))}
      <SettingsSettingRow
        title=""
        detail={
          count === 0
            ? `Nothing matches your cleanup rules.${blockers ? ` ${blockers}` : ""}`
            : `These chats match your rules.${blockers ? ` ${blockers}` : ""}`
        }
        control={
          <>
            <Button variant="quiet" disabled={cleaning} onClick={onCancel}>
              Cancel
            </Button>
            {count > 0 && (
              <ConfirmAction
                label={`Delete ${chats} for good`}
                description="Also removes each chat’s instruction, permission and decision history. This can’t be undone."
                confirmLabel="Delete chats"
                triggerVariant="secondary"
                triggerSize="md"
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
  overview: StorageOverview | undefined;
  categories: ReadonlyArray<StorageCategory>;
  stale: boolean;
  action: (id: StorageCategory["id"]) => React.ReactNode;
}) {
  const backfill = useBackfillLine();
  if (overview === undefined) {
    return (
      <SettingsRows>
        <CardBlock kind="summary">
          <SettingsSkeleton width={90} />
        </CardBlock>
        <CardBlock kind="meter">
          <SegmentedMeter segments={[]} loading />
        </CardBlock>
        <SettingsTable>
          <tbody>
            {[0, 1, 2, 3].map((index) => (
              <tr key={index}>
                <td>
                  <SettingsSkeleton width={110} />
                </td>
                <td>
                  <SettingsSkeleton width={90} />
                </td>
                <td className="settings-num">
                  <SettingsSkeleton width={48} />
                </td>
              </tr>
            ))}
          </tbody>
        </SettingsTable>
      </SettingsRows>
    );
  }
  const status = overview.status;
  const total = status.totalBytes;
  const present = categories.filter((category) => category.totalBytes > 0);
  const share = (bytes: number): string =>
    total === 0 ? "0%" : `${Math.round((bytes / total) * 100)}%`;
  return (
    <SettingsRows>
      <CardBlock kind="summary">
        <span className="settings-space-total">{formatBytes(total)}</span>
        {backfill !== undefined && (
          <StatusMark kind="word" live>
            {backfill}
          </StatusMark>
        )}
        {status.maxBytes !== null && status.overBudgetBytes > 0 && (
          <StatusMark kind="word" tone="warn">
            {formatBytes(status.overBudgetBytes)} over your {formatBytes(status.maxBytes)} limit
          </StatusMark>
        )}
      </CardBlock>
      <CardBlock kind="meter">
        <SegmentedMeter
          label="Storage by kind"
          segments={present.map((category) => ({
            key: category.id,
            value: category.totalBytes,
            color: seriesColor(categories.indexOf(category)),
            title: `${category.label}, ${formatBytes(category.totalBytes)}`
          }))}
        />
      </CardBlock>
      <SettingsTable data-stale={stale || undefined}>
        <thead>
          <tr>
            <th>What</th>
            <th />
            <th className="settings-num">Size</th>
            <th className="settings-num">Share</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {categories.map((category, index) => (
            <tr key={category.id}>
              <td title={category.description}>
                <ChartKey color={seriesColor(index)}>{category.label}</ChartKey>
              </td>
              <td className="settings-detail">{category.detail}</td>
              <td className="settings-num">{formatBytes(category.totalBytes)}</td>
              <td className="settings-num settings-share">{share(category.totalBytes)}</td>
              <td className="settings-table-action">{action(category.id)}</td>
            </tr>
          ))}
        </tbody>
      </SettingsTable>
    </SettingsRows>
  );
}

function measuredLine({
  measuring,
  checkedAt,
  now
}: {
  measuring: boolean;
  checkedAt: string | undefined;
  now: number;
}): string {
  if (checkedAt === undefined) return measuring ? "Measuring…" : "";
  const ago = measuredAgo(checkedAt, now);
  return measuring ? `Measuring… last measured ${ago}` : `Measured ${ago}`;
}

function measuredAgo(checkedAt: string, now: number): string {
  const at = new Date(checkedAt).getTime();
  if (Number.isNaN(at)) return "just now";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    return startVisiblePoll({ run: () => setNow(Date.now()), everyMs: 30_000, runNow: false });
  }, []);
  return now;
}
