import {
  mcpServerNeedsSignIn,
  MCP_OAUTH_START,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { CONNECTION_RESULT } from "@arden-hq/protocol/chat";
import {
  createMcpServer,
  installMcpPreset,
  listMcpServers,
  setMcpServerEnabled,
  startMcpOAuth
} from "@/api/mcp";
import { resumeConnectionsApi, submitConnectionResultApi } from "@/api/chat";
import { answerHere, tellDecision } from "@/actions/decisions";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { getState, type PendingConnection } from "@/stores";
import { connectionAddress, connectionsStillAsked, sameDecision } from "@/stores/decision-receipts";
import { serverForUrl } from "@/stores/mcp-connections";
import { mcpServersRemote } from "@/stores/server-lists";
import { MCP_CONNECTION_STATUS, MCP_PRESET_ID, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";
import { MCP_AUTH_MODE } from "@/lib/protocolValues/mcp";
import { RUN_APPROVAL_DECISION_DELIVERY } from "@/lib/protocolValues/runs";

export async function resolveConnection(
  connection: PendingConnection,
  approved: boolean
): Promise<void> {
  const decision = {
    address: connectionAddress(connection),
    sessionId: connection.sessionId,
    attempt: crypto.randomUUID()
  };
  await answerHere(decision, () =>
    submitConnectionResultApi({
      runId: connection.runId,
      toolId: connection.toolId,
      connectionId: connection.connectionId,
      approved,
      result:
        connection.decisionDelivery === RUN_APPROVAL_DECISION_DELIVERY.deferred
          ? { kind: CONNECTION_RESULT.cardDefault }
          : { kind: CONNECTION_RESULT.stated, text: approved ? "connected" : "not now" }
    })
  );
}

export async function resumePausedConnections(): Promise<void> {
  const state = getState();
  const attempt = crypto.randomUUID();
  const asked = connectionsStillAsked(
    [
      state.pendingConnections,
      ...[...state.sessionCache.values()].map((view) => view.pendingConnections)
    ].flat(),
    state.decisionReceipts
  )
    .map((connection) => ({
      address: connectionAddress(connection),
      sessionId: connection.sessionId,
      attempt
    }))
    .filter(
      (decision, index, all) =>
        all.findIndex((other) => sameDecision(other.address, decision.address)) === index
    );
  for (const decision of asked) tellDecision("start", decision);
  const resumed = await resumeConnectionsApi().then(
    (reply) =>
      reply.resumed.map((call) =>
        connectionAddress({
          runId: call.run_id,
          toolId: call.tool_id,
          connectionId: call.connection_id
        })
      ),
    (error: unknown) => {
      for (const decision of asked) tellDecision("failed", decision);
      throw error;
    }
  );
  for (const decision of asked)
    tellDecision(
      resumed.some((address) => sameDecision(address, decision.address)) ? "answered" : "failed",
      decision
    );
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
  if (presetId === MCP_PRESET_ID.github) {
    getState().openPanel({ panel: "settings", tab: "integrations" });
    return;
  }
  const installed = await installMcpPreset(presetId);
  const target = pickAuthTarget(installed.servers);
  if (target) {
    const oauth = await startMcpOAuth(target.name);
    if (oauth.status === MCP_OAUTH_START.pending) {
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
      if (servers !== null && (status === undefined || status === MCP_CONNECTION_STATUS.failed)) {
        signingIn.delete(watched);
      } else if (status === MCP_CONNECTION_STATUS.connected) {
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
    if (
      existing.transport.type !== MCP_TRANSPORT_TYPE.http ||
      existing.transport.auth !== MCP_AUTH_MODE.oauth
    ) {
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
    if (existing !== undefined || server.auth === MCP_AUTH_MODE.oauth) {
      const started = await startMcpOAuth(name);
      if (started.status === MCP_OAUTH_START.pending) {
        await openAuthorization(started.authorizationUrl);
        watchMcpSignIn(name);
      }
    }
  } finally {
    await loadMcpServers();
  }
}
