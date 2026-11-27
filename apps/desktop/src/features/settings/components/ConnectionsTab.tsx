import {
  CLI_TOOLS_PATH_SOURCE,
  CLI_TOOL_LOGIN,
  CLI_TOOL_SIGN_IN,
  CLI_TOOL_SKILL,
  CLI_TOOL_VERSION,
  type CliTool,
  type CliToolsReport
} from "@arden-hq/protocol/cli-tools";
import type { GoogleAccountListWire, GoogleServiceId } from "@arden-hq/protocol/google";
import type {
  GitHubConnectionState,
  McpPreset,
  McpPresetId,
  McpServer
} from "@arden-hq/protocol/mcp";
import { countOf, quoted } from "@arden-hq/std/count";
import { useState, type ReactNode } from "react";
import { resumePausedConnections } from "@/actions/connections";
import { viewSkill } from "@/actions/skills";
import { typeInNewTerminal } from "@/actions/terminalInput";
import { getCliTools, refreshCliTools } from "@/api/cliTools";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { listGoogleAccounts } from "@/api/google";
import { getGitHubConnection, listMcpPresets, listMcpServers } from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import { TabPanels } from "@/components/ui/TabPanels";
import { Toolbar } from "@/components/ui/Toolbar";
import { GoogleConnectionManage } from "@/features/settings/components/GoogleConnectionManage";
import { GoogleServiceRow } from "@/features/settings/components/GoogleServiceCard";
import { ConnectionAction } from "@/features/settings/components/mcp/connectionStatus";
import { GitHubManage, McpPresetManage } from "@/features/settings/components/mcp/McpPresetManage";
import { GitHubRow, McpPresetRow } from "@/features/settings/components/mcp/McpPresetRow";
import { McpServerRow } from "@/features/settings/components/mcp/McpServerRow";
import { ServerForm } from "@/features/settings/components/mcp/ServerForm";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsLink,
  SettingsPageAction,
  SettingsSkeleton,
  SettingsSkeletonRows,
  SettingsStatus
} from "@/features/settings/components/SettingsPage";
import { GOOGLE_SERVICE_META, GOOGLE_SERVICES } from "@/features/settings/lib/googleSetup";
import {
  isCustomServer,
  isServerOfPreset,
  serverDetailText
} from "@/features/settings/lib/mcpSetup";
import { useQuery } from "@tanstack/react-query";
import { useMutationState } from "@/hooks/useMutationState";
import { moduleState } from "@/lib/data/moduleState";
import { queryClient } from "@/lib/data/queryClient";
import { createRateLimit } from "@/lib/data/rateLimit";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { formatRelativePastAgo } from "@/lib/format/format";
import { userErrorText } from "@/lib/format/userErrorText";
import { useEventListener } from "@/lib/react/useEventListener";
import { useLatest } from "@/lib/react/useLatest";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { mcpServersRemote } from "@/stores/server-lists";

type View =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; name: string }
  | { kind: "google"; service: GoogleServiceId }
  | { kind: "googleClient" }
  | { kind: "preset"; id: McpPresetId };

interface Connections {
  google: GoogleAccountListWire;
  presets: ReadonlyArray<McpPreset>;
  servers: ReadonlyArray<McpServer>;
  github: GitHubConnectionState;
  cliTools: CliToolsReport | undefined;
}

const CLI_BRANDS: Readonly<Record<string, string>> = { gh: "github" };
const cliToolsRecheck = moduleState(() => createRateLimit({ intervalMs: 60_000 }));
const matches = (needle: string, parts: ReadonlyArray<string | undefined>) =>
  parts.join(" ").toLowerCase().includes(needle);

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
  const { google, github, cliTools } = read.data ?? {};
  const presets = read.data?.presets ?? [];
  const sharedServers = mcpServersRemote.useValue();
  const servers = sharedServers ?? read.data?.servers ?? [];
  const error = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const refresh = () => read.refetch();
  const [view, setView] = useState<View>({ kind: "list" });
  const [query, setQuery] = useState("");
  const { busy: checkingCliTools, run: runCliCheck } = useMutationState();

  const checkCliToolsAgain = async () => {
    await runCliCheck(
      async () => {
        await refreshCliTools();
      },
      { onError: (_m, cause) => console.warn("[arden] command-line tools not checked", cause) }
    );
    await refresh();
  };

  const refreshWhenVisible = useLatest(() => {
    if (!isWindowPresented()) return;
    void refresh();
    if (cliToolsRecheck().take()) void checkCliToolsAgain();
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
  const visiblePresets = presets.filter((p) => matches(needle, [p.id, p.title, p.description]));
  const visibleCustom = servers
    .filter(isCustomServer)
    .filter((s) =>
      matches(needle, [
        s.name,
        s.transport.type === "http" ? s.transport.url : s.transport.command,
        serverDetailText(s)
      ])
    );
  const visibleCli = (cliTools?.tools ?? []).filter((t) =>
    matches(needle, [
      t.name,
      t.command,
      t.description,
      t.skill.kind === CLI_TOOL_SKILL.none ? "" : t.skill.name
    ])
  );
  const visibleCount =
    visibleGoogle.length + visiblePresets.length + visibleCustom.length + visibleCli.length;
  const back = () => setView({ kind: "list" });
  const changed = async () => {
    await refresh();
  };
  const backAfterRefresh = async () => {
    await refresh();
    back();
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
              {visiblePresets.map((preset) => {
                const presetServers = servers.filter((s) => isServerOfPreset(s, preset.id));
                const onManage = () => setView({ kind: "preset", id: preset.id });
                return preset.auth.type === "token" ? (
                  <GitHubRow
                    key={preset.id}
                    preset={preset}
                    servers={presetServers}
                    github={github}
                    onChanged={changed}
                    onManage={onManage}
                  />
                ) : (
                  <McpPresetRow
                    key={preset.id}
                    preset={preset}
                    servers={presetServers}
                    onChanged={changed}
                    onManage={onManage}
                  />
                );
              })}
            </SettingsRows>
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
        {cliTools !== undefined && visibleCli.length > 0 && (
          <CliToolsSection
            report={cliTools}
            tools={visibleCli}
            checking={checkingCliTools}
            onCheckAgain={() => void checkCliToolsAgain()}
          />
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
          <Button size="md" variant="quiet" onClick={() => setView({ kind: "add" })}>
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

function cliSkillLine(skill: CliTool["skill"]): ReactNode {
  if (skill.kind === CLI_TOOL_SKILL.builtIn)
    return (
      <>
        Uses the built-in <b>{skill.name}</b> Skill
      </>
    );
  if (skill.kind === CLI_TOOL_SKILL.installed)
    return skill.enabled ? (
      <>
        Uses your <b>{skill.name}</b> Skill
      </>
    ) : (
      <>
        Your <b>{skill.name}</b> Skill is off
      </>
    );
  return "No Skill yet";
}

function CliToolsSection({
  report,
  tools,
  checking,
  onCheckAgain
}: {
  report: CliToolsReport;
  tools: ReadonlyArray<CliTool>;
  checking: boolean;
  onCheckAgain: () => void;
}) {
  const openPanel = useStore((s) => s.openPanel);
  return (
    <Section
      label="Command-line tools"
      meta={`${tools.length}`}
      foot={
        <>
          {report.path_source === CLI_TOOLS_PATH_SOURCE.loginShell
            ? "Found on the PATH your terminal uses."
            : "Found on Arden’s own PATH."}{" "}
          {checking ? (
            <span role="status">Checking…</span>
          ) : (
            <>
              Checked {formatRelativePastAgo(report.checked_at)}.{" "}
              <SettingsLink onClick={onCheckAgain}>Check again</SettingsLink>
            </>
          )}
        </>
      }
    >
      <SettingsRows>
        {tools.map((tool) => {
          let cell: ReactNode = null;
          if (tool.sign_in === CLI_TOOL_SIGN_IN.signedIn)
            cell = <SettingsStatus word="Signed in" />;
          else if (tool.sign_in === CLI_TOOL_SIGN_IN.signedOut)
            cell = <SettingsStatus word="Not signed in" tone="warn" />;

          let end: ReactNode = null;
          if (
            tool.sign_in === CLI_TOOL_SIGN_IN.signedOut &&
            tool.login.kind === CLI_TOOL_LOGIN.command
          ) {
            const { command } = tool.login;
            end = (
              <ConnectionAction
                label="Sign in"
                title={tool.name}
                disabled={false}
                onClick={() => void typeInNewTerminal(command)}
              />
            );
          } else if (tool.skill.kind !== CLI_TOOL_SKILL.none) {
            const { name } = tool.skill;
            end = (
              <ConnectionAction
                label="Open Skill"
                title={tool.name}
                disabled={false}
                onClick={() => {
                  openPanel({ panel: "settings", tab: "skills" });
                  void viewSkill(name);
                }}
              />
            );
          }

          return (
            <SettingsDataRow
              key={tool.id}
              columns="connection"
              lead={
                <BrandMark slug={CLI_BRANDS[tool.id] ?? tool.id} label={tool.name} size={ICON.XL} />
              }
              title={tool.name}
              tag={
                tool.version.kind === CLI_TOOL_VERSION.reported
                  ? `${tool.command} ${tool.version.text}`
                  : tool.command
              }
              sub={cliSkillLine(tool.skill)}
              cell={cell}
              end={end}
            />
          );
        })}
      </SettingsRows>
    </Section>
  );
}
