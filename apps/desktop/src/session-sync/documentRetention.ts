import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import {
  type SessionLivePart,
  type SessionSemanticEvent,
  SESSION_LIVE_PART_KIND
} from "@/session-sync/documentTypes";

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
    (part.kind === SESSION_LIVE_PART_KIND.tool
      ? optionalEncodedBytes(part.startEvent) +
        optionalEncodedBytes(part.progressEvent) +
        optionalEncodedBytes(part.codeModeTrace) +
        optionalEncodedBytes(part.result)
      : 0)
  );
}

function livePartStrings(part: SessionLivePart): readonly string[] {
  switch (part.kind) {
    case SESSION_LIVE_PART_KIND.text:
      return [part.key, part.messageId, part.content, part.phase ?? ""];
    case SESSION_LIVE_PART_KIND.reasoning:
      return [part.key, part.messageId, part.content];
    case SESSION_LIVE_PART_KIND.tool:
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
    case SERVER_EVENT_TYPE.RUN_STARTED:
      return `run:${event.run_id}:start`;
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
      return `run:${event.run_id}:terminal`;
    case SERVER_EVENT_TYPE.sessionUpdated:
      return `session:${event.session_id}`;
    case SERVER_EVENT_TYPE.tokenUsage:
      return ["usage", event.run_id, event.scope, event.task_id].join(":");
    case SERVER_EVENT_TYPE.runActivity:
      return `activity:${event.run_id}`;
    case SERVER_EVENT_TYPE.thinking:
      return `thinking:${event.run_id ?? "session"}`;
    case SERVER_EVENT_TYPE.inputTaken:
      return `input-taken:${event.run_id}`;
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.approvalResolved:
      return `approval:${event.tool_id}`;
    case SERVER_EVENT_TYPE.connectionNeeded:
    case SERVER_EVENT_TYPE.connectionResolved:
      return `connection:${event.tool_id}:${event.connection_id}`;
    case SERVER_EVENT_TYPE.messageIngested:
      return `message:${event.client_id}`;
    case SERVER_EVENT_TYPE.compactionStarted:
    case SERVER_EVENT_TYPE.compactionFinished:
      return `compaction:${event.run_id}`;
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
      return `focus:${event.session_id}`;
    case SERVER_EVENT_TYPE.todoUpdated:
      return `todo:${event.tool_call_id || event.run_id}`;
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
}
