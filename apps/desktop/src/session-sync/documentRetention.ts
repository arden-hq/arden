import type { SessionLivePart, SessionSemanticEvent } from "@/session-sync/documentTypes";

const utf8 = new TextEncoder();

export function encodedBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).byteLength;
}

function optionalEncodedBytes(value: unknown | undefined): number {
  return value === undefined ? 0 : encodedBytes(value);
}

export const livePartOverhead = 96;
const tombstoneOverhead = 16;

export function stringBytes(value: string): number {
  return utf8.encode(value).byteLength;
}

export function tombstoneBytes(id: string): number {
  return tombstoneOverhead + stringBytes(id);
}

export function revivedBytesOf(
  before: readonly string[],
  after: readonly string[],
  id: string | undefined
): number {
  return id === undefined ? 0 : (before.length - after.length) * tombstoneBytes(id);
}

export function measureLivePart(part: SessionLivePart): number {
  return (
    livePartOverhead +
    livePartStrings(part).reduce((total, value) => total + stringBytes(value), 0) +
    (part.kind === "tool"
      ? optionalEncodedBytes(part.startEvent) +
        optionalEncodedBytes(part.progressEvent) +
        optionalEncodedBytes(part.codeModeTrace) +
        optionalEncodedBytes(part.result)
      : 0)
  );
}

function livePartStrings(part: SessionLivePart): readonly string[] {
  switch (part.kind) {
    case "text":
      return [part.key, part.messageId, part.content, part.phase ?? ""];
    case "reasoning":
      return [part.key, part.messageId, part.content];
    case "tool":
      return [
        part.key,
        part.toolCallId,
        part.execution,
        part.name ?? "",
        part.displayName ?? "",
        part.displayTitle ?? "",
        part.semanticKind ?? "",
        part.arguments,
        part.liveOutput,
        part.progress ?? ""
      ];
  }
}

export function retainedBytesOf(
  previous: SessionLivePart,
  retainedByteDelta: number | ((part: SessionLivePart) => number) | undefined
): number | undefined {
  return typeof retainedByteDelta === "function" ? retainedByteDelta(previous) : retainedByteDelta;
}

export function semanticEventKey(event: SessionSemanticEvent): string {
  switch (event.type) {
    case "RUN_STARTED":
      return `run:${event.run_id}:start`;
    case "RUN_FINISHED":
    case "run_cancelled":
    case "RUN_ERROR":
      return `run:${event.run_id}:terminal`;
    case "session_updated":
      return `session:${event.session_id}`;
    case "token_usage":
      return ["usage", event.run_id, event.scope, event.task_id].join(":");
    case "run_activity":
      return `activity:${event.run_id}`;
    case "thinking":
      return `thinking:${event.run_id ?? "session"}`;
    case "input_taken":
      return `input-taken:${event.run_id}`;
    case "approval_needed":
    case "approval_resolved":
      return `approval:${event.tool_id}`;
    case "connection_needed":
    case "connection_resolved":
      return `connection:${event.tool_id}:${event.connection_id}`;
    case "message_ingested":
      return `message:${event.client_id}`;
    case "compaction_started":
    case "compaction_finished":
      return `compaction:${event.run_id}`;
    case "focus_updated":
    case "focus_cleared":
      return `focus:${event.session_id}`;
    case "todo_updated":
      return `todo:${event.tool_call_id || event.run_id}`;
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
}
