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
  ApprovalPresentation
} from "./chat/approval-presentation.js"
export type { CapabilityCandidate, CapabilityProposal } from "./chat/capability-proposal.js"
export type { RuntimeRunStatus, ConnectionState, ConnectionAction } from "./chat/runtime.js"
export type { SessionType, SessionListItem } from "./sessions/state-schema.js"
export type {
  AppSettingsTabId,
  AppSettingsTargetId,
  AppSettingsTargetMeta,
  AppDestination
} from "./common/navigation.js"
export { APP_DESTINATION, APP_SETTINGS_TAB, APP_SETTINGS_TARGET } from "./common/navigation.js"
export {
  APP_SETTINGS_TAB_LABELS,
  APP_SETTINGS_TARGETS,
  isAppSettingsTab,
  isAppSettingsTarget,
  resolveSettingsTab,
  resolveSettingsTarget,
  settingsTargetMeta
} from "./common/settings-targets.js"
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
  InteractionSender,
  InteractionSource,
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
  ArtifactRole,
  VisualizationLibrary,
  VisualizationManifest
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
  APPLE_APP,
  APPLE_APP_CONTACTS_MODE,
  APPLE_APP_IDS,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_ROUTES,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  appleAppsDecoders,
  appleAppsRequests,
  appleAppSupportsAct,
  applyAppleAppModesUpdate,
  DEFAULT_APPLE_APP_MODES
} from "./apple-apps/index.js"
export type {
  AppleApp,
  AppleAppContactsMode,
  AppleAppMode,
  AppleAppModes,
  AppleAppModesUpdate,
  AppleAppsLiveStatus,
  AppleAppsStateWire,
  AppleAppsUnavailableReason,
  AppleAutomationStatus,
  AppleFdaStatus,
  AppleProtectedAppStatus,
  AppleTccStatus
} from "./apple-apps/index.js"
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
