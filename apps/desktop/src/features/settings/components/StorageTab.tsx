import { SettingsRows } from "@/components/layout/SettingsRows";
import {
  STORAGE_CURRENT_SESSION,
  STORAGE_LIMIT,
  type StorageCategory,
  type StorageCleanupContext,
  type StorageCleanupPlan,
  type StorageOverview,
  type StorageSettings,
  type StorageSpaceLimit
} from "@arden-hq/protocol/storage";
import { useCallback, useMemo, useRef, useState } from "react";
import { fetchArchivedSessions } from "@/actions/session-archive";
import { refreshSessions } from "@/actions/session-roster";
import {
  executeStorageCleanupApi,
  getStorageOverviewApi,
  getStorageSettingsApi,
  previewStorageCleanupApi,
  tidyStorageApi,
  updateStorageSettingsApi
} from "@/api/storage";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Slider, SliderSkeleton } from "@/components/ui/Slider";
import { SwitchControl } from "@/components/ui/SwitchControl";
import {
  SettingsError,
  SettingsPageAction,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSubRow
} from "@/features/settings/components/SettingsPage";
import { useAutosave, AUTOSAVE_STATUS_KIND } from "@/features/settings/lib/useAutosave";
import { createReadCache } from "@/lib/data/readCache";
import { userErrorText } from "@/lib/format/userErrorText";
import { showNotice } from "@/lib/toast/toast";
import { useMutationState } from "@/hooks/useMutationState";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useStore } from "@/stores";
import { StorageFilesSection } from "./StorageFilesSection";
import { StorageRetentionSettings } from "./StorageRetentionSettings";
import { formatBytes } from "@arden-hq/std/count";
import { Stack, Section } from "@/components/layout/Layout";
import { Text } from "@/components/layout/Text";
import { CleanupPlan, SpaceUsed } from "@/features/settings/components/StorageParts";
import { measuredLine, useNow } from "@/features/settings/lib/storageUsage";
import { STORAGE_CATEGORY_ID } from "@/lib/protocolValues/storage";

const MAX_SPACE_ISSUE = "Enter at least 0.1 GB, or leave it empty for no limit.";

const parseMaxSpace = (text: string): StorageSpaceLimit | undefined => {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: STORAGE_LIMIT.unlimited };
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0.1 && value <= 1_000_000
    ? { kind: STORAGE_LIMIT.limited, gib: value }
    : undefined;
};

const MAX_DAYS = 365;
const MAX_KEPT_CHATS = 1_000;

const storageCache = createReadCache<StorageOverview>();

export function StorageTab(): React.JSX.Element {
  const openPanel = useStore((state) => state.openPanel);
  const filesSection = useRef<HTMLDivElement>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const currentSessionId = useStore((state) => state.currentSessionId);
  const pinnedSessionIds = useStore((state) => state.prefs.pinnedSessionIds);
  const reading = useCachedRead("storage", () => getStorageOverviewApi(), {
    cache: storageCache
  });
  const overview = reading.value;
  const measuring = reading.loading;
  const measureError = reading.error === null ? null : userErrorText(reading.error);
  const now = useNow();
  const [maxSpaceText, setMaxSpaceText] = useState<string | null>(null);
  const [maxSpaceIssue, setMaxSpaceIssue] = useState<string | null>(null);
  const [plan, setPlan] = useState<StorageCleanupPlan | null>(null);
  const cleanup = useMutationState();
  const { busy: cleanupBusy, error: cleanupError } = cleanup;
  const tidyMutation = useMutationState();

  const { mutate: mutateOverview, refresh: measure } = reading;
  const setOverview = useCallback(
    (next: StorageOverview) => {
      storageCache.set(next);
      mutateOverview(() => next);
    },
    [mutateOverview]
  );

  const policy = useAutosave<StorageSettings>({
    load: getStorageSettingsApi,
    save: async (patch, stored) => {
      const next = await updateStorageSettingsApi({ ...stored, ...patch });
      setOverview(next);
      return next.settings;
    }
  });

  const cleanupContext = useMemo<StorageCleanupContext>(
    () => ({
      currentSession:
        currentSessionId === null
          ? { kind: STORAGE_CURRENT_SESSION.none }
          : { kind: STORAGE_CURRENT_SESSION.session, sessionId: currentSessionId },
      pinnedSessionIds
    }),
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
    editPolicy({ maxSpace: parsed });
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
      case STORAGE_CATEGORY_ID.other:
        return (
          <Button size="sm" variant="quiet" onClick={openFiles}>
            Inspect files
          </Button>
        );
      case STORAGE_CATEGORY_ID.chats:
        return (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => openPanel({ panel: "settings", tab: "archive" })}
          >
            Manage chats
          </Button>
        );
      case STORAGE_CATEGORY_ID.skills:
        return (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => openPanel({ panel: "settings", tab: "skills" })}
          >
            Manage skills
          </Button>
        );
      case STORAGE_CATEGORY_ID.housekeeping:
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
      case STORAGE_CATEGORY_ID.channels:
      case STORAGE_CATEGORY_ID.agents:
      case STORAGE_CATEGORY_ID.knowledge:
        return null;
    }
  };

  const retryMeasure = () => {
    void measure();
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
        {policy.status.kind === AUTOSAVE_STATUS_KIND.unavailable ? (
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
                      width="narrow"
                      inputMode="decimal"
                      value={
                        maxSpaceText ??
                        (settings.maxSpace.kind === STORAGE_LIMIT.limited
                          ? String(settings.maxSpace.gib)
                          : "")
                      }
                      error={maxSpaceIssue}
                      onChange={(event) => editMaxSpace(event.target.value)}
                    />
                    <Text as="span" size="detail" tone="muted">
                      GB
                    </Text>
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
