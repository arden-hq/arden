import { mcpServerNeedsSignIn, type McpPresetId, type McpServer } from "@arden-hq/protocol/mcp";
import {
  createMcpServer,
  installMcpPreset,
  listMcpServers,
  setMcpServerEnabled,
  startMcpOAuth
} from "@/api/mcp";
import { resumeConnectionsApi, submitConnectionResultApi } from "@/api/chat";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { getState, type PendingConnection } from "@/stores";
import { serverForUrl } from "@/stores/mcp-connections";
import { mcpServersRemote } from "@/stores/server-lists";

export async function resolveConnection(
  connection: PendingConnection,
  approved: boolean
): Promise<void> {
  await submitConnectionResultApi({
    runId: connection.runId,
    toolId: connection.toolId,
    connectionId: connection.connectionId,
    approved,
    ...(connection.decisionDelivery === "deferred"
      ? {}
      : { result: approved ? "connected" : "not now" })
  });
  getState().resolvePendingConnection(connection.runId, connection.toolId, connection.connectionId);
}

export async function resumePausedConnections(): Promise<void> {
  const { resumed } = await resumeConnectionsApi();
  const state = getState();
  for (const call of resumed)
    state.resolvePendingConnection(call.run_id, call.tool_id, call.connection_id);
}

export async function loadMcpServers(): Promise<void> {
  await mcpServersRemote.refresh();
}

const PRESET_IDS: Record<McpPresetId, true> = {
  github: true,
  linear: true,
  notion: true,
  slack: true,
  vercel: true
};

function isMcpPresetId(id: string): id is McpPresetId {
  return id in PRESET_IDS;
}

export async function connectMcpPreset(presetId: string): Promise<void> {
  if (!isMcpPresetId(presetId)) throw new Error(`Unknown MCP preset: ${presetId}`);
  if (presetId === "github") {
    getState().openPanel({ panel: "settings", tab: "integrations" });
    return;
  }
  const installed = await installMcpPreset(presetId);
  const target = pickAuthTarget(installed.servers);
  if (target) {
    const oauth = await startMcpOAuth(target.name);
    if (oauth.authorizationUrl !== null) {
      await openAuthorization(oauth.authorizationUrl);
      watchMcpSignIn(target.name);
    }
  }
  await loadMcpServers();
}

const signingIn = new Map<string, number>();
let stopListening: (() => void) | undefined;

const SIGN_IN_POLL_MS = 2_000;
const SIGN_IN_WINDOW_MS = 5 * 60_000;

function watchMcpSignIn(name: string): void {
  signingIn.set(name, Date.now() + SIGN_IN_WINDOW_MS);
  if (stopListening !== undefined) return;
  const check = (): void => {
    void loadMcpServers().then(settle, () => settle());
  };
  const settle = (): void => {
    const servers = mcpServersRemote.get();
    let connected = false;
    for (const [watched, deadline] of signingIn) {
      const status = servers?.find((server) => server.name === watched)?.status;
      if (servers !== null && (status === undefined || status === "failed")) {
        signingIn.delete(watched);
      } else if (status === "connected") {
        signingIn.delete(watched);
        connected = true;
      } else if (Date.now() >= deadline) {
        signingIn.delete(watched);
      }
    }
    if (connected)
      void resumePausedConnections().catch((error: unknown) =>
        console.warn("[arden] paused connections not resumed", error)
      );
    if (signingIn.size === 0) stop();
  };
  const stop = (): void => {
    window.removeEventListener("focus", check);
    stopPoll();
    stopListening = undefined;
  };
  window.addEventListener("focus", check);
  const stopPoll = startVisiblePoll({ run: check, everyMs: SIGN_IN_POLL_MS, runNow: false });
  stopListening = stop;
}

function pickAuthTarget(servers: ReadonlyArray<McpServer>): McpServer | undefined {
  return servers.find(mcpServerNeedsSignIn);
}

function freeServerName(wanted: string, servers: ReadonlyArray<McpServer>): string {
  const taken = new Set(servers.map((server) => server.name));
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n += 1) {
    const candidate = `${wanted.slice(0, 29)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export async function connectMcpServer(server: {
  readonly name: string;
  readonly url: string;
  readonly auth: "oauth" | "none";
}): Promise<void> {
  const known = mcpServersRemote.get() ?? [...(await listMcpServers())];
  const existing = serverForUrl(known, server.url);
  if (existing !== undefined) {
    if (existing.transport.type !== "http" || existing.transport.auth !== "oauth") {
      getState().openPanel({ panel: "settings", tab: "integrations" });
      return;
    }
    if (!existing.enabled) await setMcpServerEnabled(existing.name, true);
  }
  const name =
    existing?.name ??
    (
      await createMcpServer({
        name: freeServerName(server.name, known),
        transport: {
          type: "http",
          url: server.url,
          auth: server.auth,
          headers: { set: {}, retain: [] }
        }
      })
    ).name;
  try {
    if (existing !== undefined || server.auth === "oauth") {
      const started = await startMcpOAuth(name);
      if (started.authorizationUrl !== null) {
        await openAuthorization(started.authorizationUrl);
        watchMcpSignIn(name);
      }
    }
  } finally {
    await loadMcpServers();
  }
}
