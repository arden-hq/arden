import { isRecord } from "@arden-hq/std/json";
import { toolDataOf, type ToolResult } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_RESULT } from "@/lib/protocolValues/tools";

export interface ChatSent {
  readonly sessionRef: string;
  readonly name: string;
}

export function chatSentFromToolResult(
  event: Pick<ToolResult, "name" | "is_error" | "data">
): ChatSent | undefined {
  if (event.name === undefined || toolDisplay(event.name).result !== TOOL_DISPLAY_RESULT.chatSent)
    return undefined;
  if (event.is_error === true) return undefined;
  const data = toolDataOf(event.data);
  if (!isRecord(data)) return undefined;
  const sessionRef = data["session_ref"];
  if (typeof sessionRef !== "string" || sessionRef.length === 0) return undefined;
  const [source] = Array.isArray(data["source_refs"]) ? data["source_refs"] : [];
  const title = isRecord(source) ? source["title"] : undefined;
  return {
    sessionRef,
    name: typeof title === "string" && title.trim() !== "" ? title.trim() : sessionRef
  };
}

export interface SentDoor {
  readonly id: string;
  readonly sessionRef: string;
}

export function repeatedDoors(
  sends: readonly SentDoor[],
  continuedIn: ReadonlySet<string>
): ReadonlySet<string> {
  const named = new Set(continuedIn);
  const repeated = new Set<string>();
  for (const send of sends) {
    if (named.has(send.sessionRef)) repeated.add(send.id);
    named.add(send.sessionRef);
  }
  return repeated;
}
