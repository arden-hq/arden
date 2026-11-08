import { chatDecoders, type PersistedChildAgentMetadata } from "@arden-hq/protocol/chat";
import type { ChildAgentRef } from "@/stores/types";

export function childAgentFromToolResultData(data: unknown): ChildAgentRef | undefined {
  if (!data || typeof data !== "object") return undefined;
  if (!("child_agent" in data)) return undefined;

  let child: PersistedChildAgentMetadata;
  try {
    child = chatDecoders.childAgentMetadata(data.child_agent);
  } catch (cause) {
    throw new Error("Persisted child-agent metadata is invalid", { cause });
  }

  return {
    agentRef: child.session_ref,
    sessionRef: child.session_ref,
    mode: child.mode,
    childRunId: child.run_id,
    childSessionId: child.session_id,
    status: child.status
  };
}
