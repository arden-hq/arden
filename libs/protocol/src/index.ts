import { decoderFor, runBoundary } from "./common/boundary.js"
import { ProtocolError } from "./common/errors.js"
import { encodeServerEventFrameEffect } from "./transport/sse-effect.js"
import { ServerEventSchema, type ServerEvent } from "./events/schema.js"
import {
  decodeServerEventStream,
  decodeServerEventStreamBuffer,
  decodeSseFrameStream,
  decodeSseFrames
} from "./transport/sse.js"
import type { EncodeServerEventOptions } from "./transport/contracts.js"

export type { JsonPrimitive, JsonValue, JsonRecord } from "./common/json.js"
export type * from "./chat/approvals.js"
export type {
  ApprovalPresentationField,
  ApprovalPresentationBody,
  ApprovalPresentation
} from "./chat/approval-presentation.js"
export type { CapabilityCandidate, CapabilityProposal } from "./chat/capability-proposal.js"
export type { RuntimeRunStatus, ConnectionState, ConnectionAction } from "./chat/runtime.js"
export type { SessionType, SessionListItem } from "./sessions/state-schema.js"
export type { AppSettingsTabId, AppDestination } from "./common/navigation.js"
export { APP_DESTINATION, APP_SETTINGS_TAB } from "./common/navigation.js"
export type { TodoStatus, TodoListItem } from "./common/schema.js"
export type {
  AssistantTextPhase,
  AgentResult,
  Interaction,
  InteractionActor,
  InteractionKind,
  InteractionOutcome,
  InteractionRecipient,
  InteractionReference,
  InteractionReferenceType,
  InteractionSender,
  InteractionSource,
  ConnectionArrivalOutcome,
  StreamKeepaliveEvent,
  SessionResumeSnapshot,
  SnapshotProjectionEvent,
  StreamSnapshotEvent,
  StreamLiveEvent,
  StreamOverflowEvent,
  ChatProjectionEvent,
  ChatServerEvent,
  FramedChatProjectionEvent
} from "./chat/schema.js"
export { PROVIDER_COST } from "./common/event-fields.js"
export { SERVER_EVENT_TYPE, type ServerEventType } from "./common/event-types.js"
export type {
  ChatEventFrame,
  ProviderCost,
  EventFrame,
  EventUsage,
  Framed
} from "./common/event-fields.js"
export type * from "./chat/events/run.js"
export type * from "./chat/events/text.js"
export type * from "./chat/events/tool.js"
export type * from "./chat/events/reasoning.js"
export type * from "./chat/events/approval.js"
export type * from "./chat/events/session.js"
export type * from "./events/schema.js"
export {
  ANONYMOUS_FRAME,
  SSE_DECODE_DEFAULTS,
  SSE_FRAME_ID,
  sseFrameId
} from "./transport/contracts.js"
export type * from "./transport/contracts.js"
export type { SessionPresentation, SessionOwner } from "./sessions/presentation.js"
export type * from "./common/errors.js"
export type {
  ArtifactOperation,
  ArtifactProducer,
  ArtifactRole,
  VisualizationKind,
  VisualizationLibrary,
  VisualizationManifest,
  VisualizationMode
} from "./visualizations/schema.js"
export {
  ProtocolError,
  decodeServerEventStream,
  decodeServerEventStreamBuffer,
  decodeSseFrameStream,
  decodeSseFrames
}
export {
  VISUALIZATION_KIND,
  VISUALIZATION_LIBRARIES,
  VISUALIZATION_RUNTIME_VERSION
} from "./visualizations/schema.js"
export {
  ENTITY_TARGET,
  isKnownServerEventType,
  LINK,
  RECORD_TOLD_STATUS,
  SERVER_EVENT_TYPES,
  TASK_SPACE
} from "./events/schema.js"

export const decodeServerEvent = decoderFor(ServerEventSchema, "Invalid server event")

export function encodeServerEventFrame(
  event: ServerEvent,
  options?: EncodeServerEventOptions
): string {
  return runBoundary(encodeServerEventFrameEffect(event, options), "Invalid server event", "encode")
}
