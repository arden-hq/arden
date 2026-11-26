import type { ValueTable } from "@/lib/valueTable";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { useMutationState } from "@/hooks/useMutationState";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { ICON } from "@/lib/theme/icons";
import { Toolbar } from "@/components/ui/Toolbar";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { useState, type ReactNode } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { CLI_TOOL_SKILL, type CliToolsReport } from "@arden-hq/protocol/cli-tools";
import {
  isCustomServer,
  isServerOfPreset,
  serverDetailText
} from "@/features/settings/lib/mcpSetup";
import type { GoogleAccountListResponse, GoogleServiceId } from "@arden-hq/protocol/google";
import type {
  GitHubConnectionState,
  McpPreset,
  McpPresetId,
  McpServer
} from "@arden-hq/protocol/mcp";
import { resumePausedConnections } from "@/actions/connections";
import { getCliTools, refreshCliTools } from "@/api/cliTools";
import { listGoogleAccounts } from "@/api/google";
import { getGitHubConnection, listMcpPresets, listMcpServers } from "@/api/mcp";
import { mcpServersRemote } from "@/stores/server-lists";
import { createReadCache } from "@/lib/data/readCache";
import { moduleState } from "@/lib/data/moduleState";
import { createRateLimit } from "@/lib/data/rateLimit";
import { useCachedRead } from "@/hooks/useCachedRead";
import { BrandMark } from "@/components/brand/BrandMark";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import { TabPanels } from "@/components/ui/TabPanels";
import { CliToolsSection } from "@/features/settings/components/CliToolsSection";
import { GoogleConnectionManage } from "@/features/settings/components/GoogleConnectionManage";
import { GoogleServiceRow } from "@/features/settings/components/GoogleServiceCard";
import {
  GOOGLE_SERVICES,
  GOOGLE_SERVICE_META
} from "@/features/settings/components/googleServices";
import { GitHubManage, GitHubRow } from "@/features/settings/components/mcp/GitHubConnection";
import { McpServerRow } from "@/features/settings/components/mcp/McpServerRow";
import { McpPresetRow } from "@/features/settings/components/mcp/McpPresetRow";
import { McpPresetManage } from "@/features/settings/components/mcp/McpPresetManage";
import { ServerForm } from "@/features/settings/components/mcp/ServerForm";
import { Section, Stack } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { userErrorText } from "@/lib/format/userErrorText";
import { quoted } from "@arden-hq/std/count";
import { useEventListener } from "@/lib/react/useEventListener";
import { useSubscription } from "@/lib/react/useSubscription";
import { MCP_PRESET_O_AUTH_TYPE, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";

type View =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; name: string }
  | { kind: "google"; service: GoogleServiceId }
  | { kind: "googleClient" }
  | { kind: "preset"; id: McpPresetId };

const VIEW_KIND: ValueTable<View["kind"]> = {
  google: "google",
  add: "add",
  edit: "edit",
  list: "list",
  preset: "preset",
  googleClient: "googleClient"
};

interface Connections {
  readonly google: GoogleAccountListResponse;
  readonly presets: ReadonlyArray<McpPreset>;
  readonly servers: ReadonlyArray<McpServer>;
  readonly github: GitHubConnectionState;
  readonly cliTools: CliToolsReport | undefined;
}
const connectionsCache = createReadCache<Connections>();

const CLI_TOOLS_RECHECK_MS = 60_000;
const cliToolsRecheck = moduleState(() => createRateLimit({ intervalMs: CLI_TOOLS_RECHECK_MS }));

async function readConnections(): Promise<Connections> {
  const [google, presets, servers, github, cliTools] = await Promise.all([
    listGoogleAccounts(),
    listMcpPresets(),
    listMcpServers(),
    getGitHubConnection(),
    getCliTools().catch((error: unknown) => {
      console.warn("[arden] command-line tools not read", error);
      return undefined;
    })
  ]);
  void invalidateEventCatalog();
  mcpServersRemote.set([...servers]);
  await resumePausedConnections().catch((error: unknown) =>
    console.warn("[arden] paused connections not resumed", error)
  );
  return { google, presets, servers, github, cliTools };
}

export function ConnectionsTab(): React.JSX.Element {
  const read = useCachedRead("connections", readConnections, { cache: connectionsCache });
  const google = read.value?.google;
  const presets = read.value?.presets ?? [];
  const sharedServers = mcpServersRemote.useValue();
  const servers = sharedServers ?? read.value?.servers ?? [];
  const github = read.value?.github;
  const cliTools = read.value?.cliTools;
  const error = read.loading || read.error === null ? null : userErrorText(read.error);
  const refresh = read.refresh;
  const [view, setView] = useState<View>({ kind: "list" });
  const [query, setQuery] = useState("");
  const { busy: checkingCliTools, run: runCliCheck } = useMutationState();
  const checkCliToolsAgain = async (): Promise<void> => {
    await runCliCheck(
      async () => {
        await refreshCliTools();
      },
      {
        onError: (_message, cause) => {
          console.warn("[arden] command-line tools not checked", cause);
        }
      }
    );
    await refresh();
  };

  const refreshWhenVisible = useLatest((): void => {
    if (!isWindowPresented()) return;
    void refresh();
    if (cliToolsRecheck().take()) void checkCliToolsAgain();
  });
  useEventListener(window, "focus", () => refreshWhenVisible.current());
  useSubscription(
    () => subscribeWindowPresentation(() => refreshWhenVisible.current()),
    [refreshWhenVisible]
  );

  const loaded = read.value !== undefined;
  const editing =
    view.kind === VIEW_KIND.edit ? servers.find((server) => server.name === view.name) : undefined;
  const managedPreset =
    view.kind === VIEW_KIND.preset ? presets.find((preset) => preset.id === view.id) : undefined;
  const customServers = servers.filter(isCustomServer);
  const needle = query.trim().toLowerCase();
  const visibleGoogleServices = GOOGLE_SERVICES.filter((service) => {
    const meta = GOOGLE_SERVICE_META[service];
    return `${service} ${meta.label} ${meta.subtitle}`.toLowerCase().includes(needle);
  });
  const visiblePresets = presets.filter((preset) =>
    `${preset.id} ${preset.title} ${preset.description}`.toLowerCase().includes(needle)
  );
  const visibleCustomServers = customServers.filter((server) => {
    const endpoint =
      server.transport.type === MCP_TRANSPORT_TYPE.http
        ? server.transport.url
        : server.transport.command;
    return `${server.name} ${endpoint} ${serverDetailText(server) ?? ""}`
      .toLowerCase()
      .includes(needle);
  });
  const visibleCliTools = (cliTools?.tools ?? []).filter((tool) => {
    const skill = tool.skill.kind === CLI_TOOL_SKILL.none ? "" : tool.skill.name;
    return `${tool.name} ${tool.command} ${tool.description} ${skill}`
      .toLowerCase()
      .includes(needle);
  });
  const visibleCount =
    visibleGoogleServices.length +
    visiblePresets.length +
    visibleCustomServers.length +
    visibleCliTools.length;
  const back = () => setView({ kind: "list" });
  const changed = async () => {
    await refresh();
  };

  const renderList = (): ReactNode => {
    if (error !== null && !loaded) {
      return (
        <SettingsError
          title="Couldn’t load connections"
          message={settingsErrorMessage(error)}
          onRetry={() => void refresh()}
        />
      );
    }
    if (!loaded) {
      return (
        <>
          <Section label="Google" meta={`${GOOGLE_SERVICES.length}`}>
            <SettingsRows>
              {GOOGLE_SERVICES.map((service) => (
                <SettingsDataRow
                  key={service}
                  columns="connection"
                  lead={
                    <BrandMark
                      slug={GOOGLE_SERVICE_META[service].brand}
                      label={GOOGLE_SERVICE_META[service].label}
                      size={ICON.XL}
                    />
                  }
                  title={GOOGLE_SERVICE_META[service].label}
                  sub={GOOGLE_SERVICE_META[service].subtitle}
                  cell={<SettingsSkeleton width={80} />}
                />
              ))}
            </SettingsRows>
          </Section>
          <Section label="Services">
            <SettingsRows>
              {[0, 1, 2].map((index) => (
                <SettingsDataRow
                  key={index}
                  columns="connection"
                  title={<SettingsSkeleton width={120} />}
                  sub={<SettingsSkeleton width={260} />}
                  cell={<SettingsSkeleton width={80} />}
                />
              ))}
            </SettingsRows>
          </Section>
        </>
      );
    }
    if (visibleCount === 0) {
      return <SettingsEmpty title={`No connections match ${quoted(query)}`} />;
    }
    return (
      <>
        {error !== null && (
          <SettingsError
            title="Couldn’t update connections"
            message={settingsErrorMessage(error)}
            onRetry={() => void refresh()}
          />
        )}
        {visibleGoogleServices.length > 0 && (
          <Section label="Google" meta={`${visibleGoogleServices.length}`}>
            <SettingsRows>
              {visibleGoogleServices.map((service) => (
                <GoogleServiceRow
                  key={service}
                  service={service}
                  accounts={google?.accounts ?? []}
                  oauthConfigured={google?.oauthConfigured ?? false}
                  onManage={() => {
                    setView({ kind: "google", service });
                    void refresh();
                  }}
                />
              ))}
              <SettingsDataRow
                columns="connection"
                title="Google client"
                end={
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label="Google client settings"
                    onClick={() => setView({ kind: "googleClient" })}
                  >
                    Settings
                  </Button>
                }
              />
            </SettingsRows>
          </Section>
        )}
        {visiblePresets.length > 0 && (
          <Section label="Services" meta={`${visiblePresets.length}`}>
            <SettingsRows>
              {visiblePresets.map((preset) =>
                preset.auth.type === MCP_PRESET_O_AUTH_TYPE.token ? (
                  <GitHubRow
                    key={preset.id}
                    preset={preset}
                    servers={servers.filter((server) => isServerOfPreset(server, preset.id))}
                    github={github}
                    onChanged={changed}
                    onManage={() => setView({ kind: "preset", id: preset.id })}
                  />
                ) : (
                  <McpPresetRow
                    key={preset.id}
                    preset={preset}
                    servers={servers.filter((server) => isServerOfPreset(server, preset.id))}
                    onChanged={changed}
                    onManage={() => setView({ kind: "preset", id: preset.id })}
                  />
                )
              )}
            </SettingsRows>
          </Section>
        )}
        {visibleCustomServers.length > 0 && (
          <Section label="Your connections" meta={`${visibleCustomServers.length}`}>
            <SettingsRows>
              {visibleCustomServers.map((server) => (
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
        {cliTools !== undefined && visibleCliTools.length > 0 && (
          <CliToolsSection
            report={cliTools}
            tools={visibleCliTools}
            checking={checkingCliTools}
            onCheckAgain={() => void checkCliToolsAgain()}
          />
        )}
      </>
    );
  };

  const renderView = (): ReactNode => {
    if (view.kind === VIEW_KIND.add) {
      return (
        <ServerForm
          mode="add"
          onClose={back}
          onSaved={async () => {
            await refresh();
            back();
          }}
        />
      );
    }
    if (view.kind === VIEW_KIND.edit && editing) {
      return (
        <ServerForm
          mode="edit"
          server={editing}
          onClose={back}
          onSaved={changed}
          onRemoved={async () => {
            await refresh();
            back();
          }}
        />
      );
    }
    if (view.kind === VIEW_KIND.google || view.kind === VIEW_KIND.googleClient) {
      return (
        <GoogleConnectionManage
          service={view.kind === VIEW_KIND.google ? view.service : "gmail"}
          clientSettings={view.kind === VIEW_KIND.googleClient}
          accounts={google?.accounts ?? []}
          oauthConfigured={google?.oauthConfigured ?? false}
          pendingOAuth={google?.pendingOAuth ?? []}
          onClose={back}
          onChanged={changed}
        />
      );
    }
    if (
      view.kind === VIEW_KIND.preset &&
      managedPreset?.auth.type === MCP_PRESET_O_AUTH_TYPE.token
    ) {
      return (
        <GitHubManage
          preset={managedPreset}
          servers={servers.filter((server) => isServerOfPreset(server, managedPreset.id))}
          github={github}
          onClose={back}
          onChanged={changed}
        />
      );
    }
    if (view.kind === VIEW_KIND.preset && managedPreset) {
      return (
        <McpPresetManage
          preset={managedPreset}
          servers={servers.filter((server) => isServerOfPreset(server, managedPreset.id))}
          onClose={back}
          onChanged={changed}
          onDisconnected={async () => {
            await refresh();
            back();
          }}
        />
      );
    }
    return (
      <Stack gap="view">
        <SettingsPageAction>
          <Button size="md" variant="quiet" onClick={() => setView({ kind: "add" })}>
            Add a connection
          </Button>
        </SettingsPageAction>
        <Toolbar label="Find connections">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search connections"
            trailing={
              loaded
                ? `${visibleCount} ${visibleCount === 1 ? "connection" : "connections"}`
                : undefined
            }
            fill
          />
        </Toolbar>
        {renderList()}
      </Stack>
    );
  };

  return (
    <TabPanels value={viewKey(view)} direction={view.kind === VIEW_KIND.list ? -1 : 1}>
      {renderView()}
    </TabPanels>
  );
}

function viewKey(view: View): string {
  switch (view.kind) {
    case VIEW_KIND.list:
    case VIEW_KIND.add:
    case VIEW_KIND.googleClient:
      return view.kind;
    case VIEW_KIND.edit:
      return `edit:${view.name}`;
    case VIEW_KIND.google:
      return `google:${view.service}`;
    case VIEW_KIND.preset:
      return `preset:${view.id}`;
  }
}
