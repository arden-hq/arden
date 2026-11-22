import type { ConnectionNeededEvent } from "@arden-hq/protocol";
import type { RuntimeConnectionSnapshot } from "@arden-hq/protocol/chat";
import type { PendingConnection } from "@/stores/types";

export function pendingConnectionFromSnapshot(
  connection: RuntimeConnectionSnapshot
): PendingConnection {
  return {
    runId: connection.run_id,
    ...(connection.decision_delivery === undefined
      ? {}
      : { decisionDelivery: connection.decision_delivery }),
    sessionId: connection.session_id ?? undefined,
    toolId: connection.tool_id,
    integrationId: connection.integration_id,
    connectionId: connection.connection_id,
    label: connection.label,
    reason: connection.reason,
    detail: connection.detail,
    capability: connection.capability,
    action: connection.action,
    settingsTab: connection.settings_tab,
    requiredScopes: [...connection.required_scopes],
    source: connection.source,
    accountRef: connection.account_ref ?? undefined
  };
}

export function pendingConnectionFromEvent(event: ConnectionNeededEvent): PendingConnection {
  const session = event.decision_route?.source_session_id ?? event.session_id;
  return pendingConnectionFromSnapshot({
    ...event,
    ...(session == null ? {} : { session_id: session }),
    decision_delivery: event.decision_route?.source_kind === "deferred" ? "deferred" : "blocking"
  });
}

export const connectionTitle = (connection: PendingConnection): string =>
  connection.source === "recovery"
    ? `${connection.label} needs attention`
    : `Connect ${connection.label}`;
