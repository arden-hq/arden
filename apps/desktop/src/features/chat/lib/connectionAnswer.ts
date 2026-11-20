import { UI_ROLE } from "@/stores/types";
import type { ConnectionArrival } from "@arden-hq/protocol/chat";
import { mcpServersRemote } from "@/stores/server-lists";
import { useEffect, useState } from "react";
import { listMcpOffers, type McpOfferRecord } from "@/api/mcp";
import { useStore, type UiMessage } from "@/stores";

const INDEXES = new WeakMap<ReadonlyMap<string, UiMessage>, Map<string, ConnectionArrival>>();

function answersIn(messages: ReadonlyMap<string, UiMessage>): Map<string, ConnectionArrival> {
  const cached = INDEXES.get(messages);
  if (cached !== undefined) return cached;
  const index = new Map<string, ConnectionArrival>();
  for (const message of messages.values()) {
    if (message.role === UI_ROLE.user && message.connection !== undefined)
      index.set(message.connection.tool_call_id, message.connection);
  }
  INDEXES.set(messages, index);
  return index;
}

export function useConnectionAnswer(toolCallId: string): ConnectionArrival | undefined {
  return useStore((state) => answersIn(state.messages).get(toolCallId));
}

export function useOfferRecord(
  sessionId: string | null,
  toolCallId: string
): McpOfferRecord | null | undefined {
  const servers = mcpServersRemote.useValue();
  const [record, setRecord] = useState<McpOfferRecord | null | undefined>(undefined);
  useEffect(() => {
    if (sessionId === null) return;
    let live = true;
    void listMcpOffers(sessionId)
      .then((offers) => {
        if (live) setRecord(offers.find((offer) => offer.tool_call_id === toolCallId) ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sessionId, toolCallId, servers]);
  return record;
}
