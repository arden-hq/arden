import type { AppleApp, AppleAppsStateWire } from "@arden-hq/protocol/apple-apps";
import type { GoogleAccountListWire } from "@arden-hq/protocol/google";
import type { GitHubConnectionState, McpPreset, McpServer } from "@arden-hq/protocol/mcp";
import type { SignalConnectionId } from "@arden-hq/protocol/signals";
import { countOf, quoted } from "@arden-hq/std/count";
import { useRef, useState, type ReactNode } from "react";
import { resumePausedConnections } from "@/actions/connections";
import { getAppleAppsState } from "@/api/appleApps";
import { getSignalsOverview } from "@/api/signals";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { listGoogleAccounts } from "@/api/google";
import { getGitHubConnection, listMcpPresets, listMcpServers } from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import { TabPanels } from "@/components/ui/TabPanels";
import { createTabs } from "@/components/ui/Tabs";
import { Toolbar } from "@/components/ui/Toolbar";
import { AppleAppsSection } from "@/features/settings/components/AppleAppsSection";
import { GoogleConnectionManage } from "@/features/settings/components/GoogleConnectionManage";
import { GoogleServiceRow } from "@/features/settings/components/GoogleServiceCard";
import { GitHubManage, McpPresetManage } from "@/features/settings/components/mcp/McpPresetManage";
import { GitHubRow, McpPresetRow } from "@/features/settings/components/mcp/McpPresetRow";
import { McpServerRow } from "@/features/settings/components/mcp/McpServerRow";
import { ServerForm } from "@/features/settings/components/mcp/ServerForm";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSkeleton,
  SettingsSkeletonRows
} from "@/features/settings/components/SettingsPage";
import { GOOGLE_SERVICE_META, GOOGLE_SERVICES } from "@/actions/googleSetup";
import { isCustomServer, isServerOfPreset, serverDetailText } from "@/actions/mcpSetup";
import {
  APPLE_APPS_QUERY_KEY,
  deriveAppleAppsVisibility,
  filterAppleApps,
  mergeAppleAppModeState
} from "@/features/settings/lib/appleApps";
import {
  SIGNALS_QUERY_KEY,
  connectionEventsSummary,
  googleSignalConnectionId,
  presetSignalConnectionId
} from "@/features/settings/lib/connectionEvents";
import {
  CATALOG_CATEGORY_ALL,
  availableCategoryTabs,
  filterAvailablePresets,
  orderPresetsConnectedFirst,
  resolveCategoryFilter,
  shouldShowCategoryTabs,
  type CatalogCategoryFilter
} from "@/features/settings/lib/connectionsCatalog";
import { useSettingsFocus } from "@/features/settings/lib/settingsFocusContext";
import {
  connectionsViewForTarget,
  type ConnectionsView
} from "@/features/settings/lib/settingsTarget";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/data/queryClient";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useLatest } from "@/lib/react/useLatest";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { mcpServersRemote } from "@/stores/server-lists";

type View = ConnectionsView;

interface Connections {
  google: GoogleAccountListWire;
  presets: ReadonlyArray<McpPreset>;
  servers: ReadonlyArray<McpServer>;
  github: GitHubConnectionState;
}

const { Tabs: CategoryTabs, Tab: CategoryTab } = createTabs<CatalogCategoryFilter>();

const matches = (needle: string, parts: ReadonlyArray<string | undefined>) =>
  parts.join(" ").toLowerCase().includes(needle);

async function readConnections(): Promise<Connections> {
  const [google, presets, servers, github] = await Promise.all([
    listGoogleAccounts(),
    listMcpPresets(),
    listMcpServers(),
    getGitHubConnection()
  ]);
  void invalidateEventCatalog();
  void queryClient.invalidateQueries({ queryKey: SIGNALS_QUERY_KEY });
  mcpServersRemote.set([...servers]);
  await resumePausedConnections().catch((error: unknown) =>
    console.warn("[arden] paused connections not resumed", error)
  );
  return { google, presets, servers, github };
}

function viewKey(view: View): string {
  if (view.kind === "edit") return `edit:${view.name}`;
  if (view.kind === "google") return `google:${view.service}`;
  if (view.kind === "preset") return `preset:${view.id}`;
  return view.kind;
}

export function ConnectionsTab(): React.JSX.Element {
  const read = useQuery(
    {
      queryKey: ["connections"],
      queryFn: readConnections
    },
    queryClient
  );
  const appleAppsRevisionRef = useRef(0);
  const appleAppsRead = useQuery(
    {
      queryKey: APPLE_APPS_QUERY_KEY,
      queryFn: async () => {
        const rev = appleAppsRevisionRef.current + 1;
        appleAppsRevisionRef.current = rev;
        const next = await getAppleAppsState();
        if (rev !== appleAppsRevisionRef.current) {
          return queryClient.getQueryData<AppleAppsStateWire>(APPLE_APPS_QUERY_KEY) ?? next;
        }
        return next;
      }
    },
    queryClient
  );
  const signalsRead = useQuery(
    {
      queryKey: SIGNALS_QUERY_KEY,
      queryFn: getSignalsOverview
    },
    queryClient
  );
  const { google, github } = read.data ?? {};
  const presets = read.data?.presets ?? [];
  const sharedServers = mcpServersRemote.useValue();
  const servers = sharedServers ?? read.data?.servers ?? [];
  const error = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const appleAppsError =
    appleAppsRead.isFetching || appleAppsRead.error === null
      ? null
      : userErrorText(appleAppsRead.error);
  const refreshAppleApps = async (): Promise<void> => {
    const rev = appleAppsRevisionRef.current + 1;
    appleAppsRevisionRef.current = rev;
    const next = await getAppleAppsState({ refresh: true });
    if (rev !== appleAppsRevisionRef.current) return;
    queryClient.setQueryData<AppleAppsStateWire>(APPLE_APPS_QUERY_KEY, next);
  };
  const handleAppleAppsMutationStart = (): void => {
    appleAppsRevisionRef.current += 1;
    void queryClient.cancelQueries({ queryKey: APPLE_APPS_QUERY_KEY });
  };
  const handleAppleAppsStateChange = (next: AppleAppsStateWire, app: AppleApp): void => {
    appleAppsRevisionRef.current += 1;
    queryClient.setQueryData<AppleAppsStateWire>(APPLE_APPS_QUERY_KEY, (current) =>
      mergeAppleAppModeState(current, app, next)
    );
  };
  const refresh = () => read.refetch();
  const settingsFocus = useSettingsFocus();
  const [view, setView] = useState<View>(
    () => connectionsViewForTarget(settingsFocus.target) ?? { kind: "list" }
  );
  const lastFocusArrivalRef = useRef<number>(
    settingsFocus.target !== null ? settingsFocus.arrival : 0
  );
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CatalogCategoryFilter>(CATALOG_CATEGORY_ALL);

  useAfterLayout(() => {
    if (settingsFocus.arrival === 0) {
      lastFocusArrivalRef.current = 0;
      return;
    }
    if (settingsFocus.arrival === lastFocusArrivalRef.current) return;
    const nextView = connectionsViewForTarget(settingsFocus.target);
    if (nextView === null) return;
    lastFocusArrivalRef.current = settingsFocus.arrival;
    if (nextView.kind === "list") setQuery("");
    setView(nextView);
  }, [settingsFocus.arrival, settingsFocus.target]);

  const refreshWhenVisible = useLatest(() => {
    if (!isWindowPresented()) return;
    void refresh();
    void refreshAppleApps().catch((refreshError: unknown) => {
      console.warn("[arden] Apple apps refresh failed", refreshError);
    });
  });
  useEventListener(window, "focus", () => refreshWhenVisible.current());
  useSubscription(
    () => subscribeWindowPresentation(() => refreshWhenVisible.current()),
    [refreshWhenVisible]
  );

  const loaded = read.data !== undefined;
  const editing = view.kind === "edit" ? servers.find((s) => s.name === view.name) : undefined;
  const managedPreset = view.kind === "preset" ? presets.find((p) => p.id === view.id) : undefined;
  const needle = query.trim().toLowerCase();

  const visibleGoogle = GOOGLE_SERVICES.filter((s) =>
    matches(needle, [s, GOOGLE_SERVICE_META[s].label, GOOGLE_SERVICE_META[s].subtitle])
  );
  const appleVisibility =
    appleAppsRead.data === undefined
      ? { kind: "hidden" as const }
      : deriveAppleAppsVisibility(appleAppsRead.data, needle);
  const showAppleError =
    appleAppsRead.data === undefined &&
    appleAppsError !== null &&
    filterAppleApps(needle).length > 0;
  let appleVisibleCount = 0;
  if (appleVisibility.kind === "apps") {
    appleVisibleCount = appleVisibility.apps.length;
  } else if (appleVisibility.kind === "unavailable") {
    appleVisibleCount = appleVisibility.matchedCount;
  } else if (showAppleError) {
    appleVisibleCount = 1;
  }
  const visiblePresets = presets.filter((p) => matches(needle, [p.id, p.title, p.description]));
  const orderedPresets = orderPresetsConnectedFirst(visiblePresets, servers, github);
  const categoryTabs = availableCategoryTabs(orderedPresets);
  const effectiveCategory = resolveCategoryFilter(category, categoryTabs);
  const showCategoryTabs = shouldShowCategoryTabs(orderedPresets, categoryTabs, needle);
  const filteredPresets = filterAvailablePresets(orderedPresets, effectiveCategory, needle);
  const visibleCustom = servers
    .filter(isCustomServer)
    .filter((s) =>
      matches(needle, [
        s.name,
        s.transport.type === "http" ? s.transport.url : s.transport.command,
        serverDetailText(s)
      ])
    );
  const visibleCount =
    visibleGoogle.length + appleVisibleCount + visiblePresets.length + visibleCustom.length;
  const back = () => setView({ kind: "list" });
  const changed = async () => {
    await refresh();
  };
  const backAfterRefresh = async () => {
    await refresh();
    back();
  };

  const eventsSummaryOf = (connectionId: SignalConnectionId | undefined): string | undefined =>
    connectionId === undefined
      ? undefined
      : connectionEventsSummary(signalsRead.data, connectionId);

  const renderPresetRow = (preset: McpPreset): ReactNode => {
    const presetServers = servers.filter((s) => isServerOfPreset(s, preset.id));
    const onManage = () => setView({ kind: "preset", id: preset.id });
    const eventsSummary = eventsSummaryOf(presetSignalConnectionId(preset.id));
    if (preset.auth.type === "token") {
      return (
        <GitHubRow
          key={preset.id}
          preset={preset}
          servers={presetServers}
          github={github}
          eventsSummary={eventsSummary}
          onChanged={changed}
          onManage={onManage}
        />
      );
    }
    return (
      <McpPresetRow
        key={preset.id}
        preset={preset}
        servers={presetServers}
        eventsSummary={eventsSummary}
        onChanged={changed}
        onManage={onManage}
      />
    );
  };

  const renderList = (): ReactNode => {
    if (error !== null && !loaded)
      return (
        <SettingsError
          title="Couldn’t load connections"
          message={error}
          onRetry={() => void refresh()}
        />
      );
    if (!loaded) {
      return (
        <>
          <Section label="Google" meta={`${GOOGLE_SERVICES.length}`}>
            <SettingsRows>
              {GOOGLE_SERVICES.map((s) => (
                <SettingsDataRow
                  key={s}
                  columns="connection"
                  lead={
                    <BrandMark
                      slug={GOOGLE_SERVICE_META[s].brand}
                      label={GOOGLE_SERVICE_META[s].label}
                      size={ICON.XL}
                    />
                  }
                  title={GOOGLE_SERVICE_META[s].label}
                  sub={GOOGLE_SERVICE_META[s].subtitle}
                  cell={<SettingsSkeleton width={80} />}
                />
              ))}
            </SettingsRows>
          </Section>
          <Section label="Services">
            <SettingsSkeletonRows columns="connection" title={120} sub={260} cell={80} />
          </Section>
        </>
      );
    }
    if (visibleCount === 0)
      return <SettingsEmpty title={`No connections match ${quoted(query)}`} />;

    return (
      <>
        {error !== null && (
          <SettingsError
            title="Couldn’t update connections"
            message={error}
            onRetry={() => void refresh()}
          />
        )}
        {visibleGoogle.length > 0 && (
          <Section label="Google" meta={`${visibleGoogle.length}`}>
            <SettingsRows>
              {visibleGoogle.map((service) => (
                <GoogleServiceRow
                  key={service}
                  service={service}
                  accounts={google?.accounts ?? []}
                  oauthConfigured={google?.oauth_configured ?? false}
                  eventsSummary={eventsSummaryOf(googleSignalConnectionId(service))}
                  onManage={() => {
                    setView({ kind: "google", service });
                    void refresh();
                  }}
                />
              ))}
              <SettingsDataRow
                columns="connection"
                title="Google client"
                onOpen={() => setView({ kind: "googleClient" })}
              />
            </SettingsRows>
          </Section>
        )}
        {appleAppsRead.data !== undefined && (
          <AppleAppsSection
            state={appleAppsRead.data}
            needle={needle}
            onModeMutationStart={handleAppleAppsMutationStart}
            onStateChange={handleAppleAppsStateChange}
            onRefresh={refreshAppleApps}
          />
        )}
        {showAppleError && appleAppsError !== null && (
          <Section label="Apple apps">
            <SettingsError
              title="Couldn’t load Apple apps"
              message={appleAppsError}
              onRetry={() => void appleAppsRead.refetch()}
            />
          </Section>
        )}
        {orderedPresets.length > 0 && (
          <Section label="Services" meta={`${orderedPresets.length}`}>
            <Stack gap="md">
              {showCategoryTabs && (
                <CategoryTabs
                  variant="pill"
                  label="Service categories"
                  value={effectiveCategory}
                  onChange={setCategory}
                >
                  {categoryTabs.map((tab) => (
                    <CategoryTab key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
                  ))}
                </CategoryTabs>
              )}
              <SettingsRows>
                {filteredPresets.map((preset) => renderPresetRow(preset))}
              </SettingsRows>
            </Stack>
          </Section>
        )}
        {visibleCustom.length > 0 && (
          <Section label="Your connections" meta={`${visibleCustom.length}`}>
            <SettingsRows>
              {visibleCustom.map((server) => (
                <McpServerRow
                  key={server.name}
                  server={server}
                  onManage={() => setView({ kind: "edit", name: server.name })}
                  onChanged={changed}
                />
              ))}
            </SettingsRows>
          </Section>
        )}
      </>
    );
  };

  let body: ReactNode;
  if (view.kind === "add") {
    body = <ServerForm mode="add" onClose={back} onSaved={backAfterRefresh} />;
  } else if (view.kind === "edit" && editing) {
    body = (
      <ServerForm
        mode="edit"
        server={editing}
        onClose={back}
        onSaved={changed}
        onRemoved={backAfterRefresh}
      />
    );
  } else if (view.kind === "google" || view.kind === "googleClient") {
    body = (
      <GoogleConnectionManage
        service={view.kind === "google" ? view.service : "gmail"}
        clientSettings={view.kind === "googleClient"}
        accounts={google?.accounts ?? []}
        oauthConfigured={google?.oauth_configured ?? false}
        pendingOAuth={google?.pending_oauth ?? []}
        onClose={back}
        onChanged={changed}
      />
    );
  } else if (view.kind === "preset" && managedPreset) {
    const presetServers = servers.filter((s) => isServerOfPreset(s, managedPreset.id));
    body =
      managedPreset.auth.type === "token" ? (
        <GitHubManage
          preset={managedPreset}
          servers={presetServers}
          github={github}
          onClose={back}
          onChanged={changed}
        />
      ) : (
        <McpPresetManage
          preset={managedPreset}
          servers={presetServers}
          onClose={back}
          onChanged={changed}
          onDisconnected={backAfterRefresh}
        />
      );
  } else {
    body = (
      <Stack gap="view">
        <SettingsPageAction>
          <Button size="md" onClick={() => setView({ kind: "add" })}>
            Add a connection
          </Button>
        </SettingsPageAction>
        <Toolbar label="Find connections">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search connections"
            trailing={loaded ? countOf(visibleCount, "connection") : undefined}
            fill
          />
        </Toolbar>
        {renderList()}
      </Stack>
    );
  }

  return (
    <TabPanels value={viewKey(view)} direction={view.kind === "list" ? -1 : 1}>
      {body}
    </TabPanels>
  );
}
