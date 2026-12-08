import { TRIGGER_TYPE, type Automation } from "@arden-hq/protocol/automations";
import type { GoogleServiceId } from "@arden-hq/protocol/google";
import type { McpPresetId } from "@arden-hq/protocol/mcp";
import {
  CONNECTION_EVENTS,
  CONNECTION_EVENT_TYPES,
  SIGNAL_CONNECTION_ID,
  SIGNAL_ERROR_KIND,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_TIMESTAMP,
  type ConnectionEventType,
  type SignalConnectionId,
  type SignalEventToggleResponseWire,
  type SignalSourceStatusWire,
  type SignalTimestampWire,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { formatClock } from "@arden-hq/std/time";

export const SIGNALS_QUERY_KEY = ["signals"] as const;

export const CONNECTION_EVENT_ROW_LABEL: Record<ConnectionEventType, string> = {
  "email.received": "New email",
  "calendar.changed": "Calendar changed",
  event_approaching: "Event approaching",
  event_ended: "Event ended",
  "github.received": "New notification",
  "gitlab.received": "New to-do",
  "linear.received": "Assigned or mentioned",
  "sentry.received": "New issue",
  "vercel.received": "New deployment",
  "stripe.received": "New event",
  "imessage.received": "New message"
};

export function googleSignalConnectionId(service: GoogleServiceId): SignalConnectionId | undefined {
  switch (service) {
    case "gmail":
      return SIGNAL_CONNECTION_ID.gmail;
    case "calendar":
      return SIGNAL_CONNECTION_ID.calendar;
    case "google_drive":
      return undefined;
  }
}

export function presetSignalConnectionId(presetId: McpPresetId): SignalConnectionId | undefined {
  switch (presetId) {
    case "github":
      return SIGNAL_CONNECTION_ID.github;
    case "gitlab":
      return SIGNAL_CONNECTION_ID.gitlab;
    case "linear":
      return SIGNAL_CONNECTION_ID.linear;
    case "sentry":
      return SIGNAL_CONNECTION_ID.sentry;
    case "vercel":
      return SIGNAL_CONNECTION_ID.vercel;
    case "stripe":
      return SIGNAL_CONNECTION_ID.stripe;
    case "cloudflare":
    case "granola":
    case "notion":
    case "posthog":
    case "slack":
    case "supabase":
      return undefined;
  }
}

export function eventTypesForConnection(
  connectionId: SignalConnectionId
): ReadonlyArray<ConnectionEventType> {
  return CONNECTION_EVENT_TYPES.filter(
    (eventType) => CONNECTION_EVENTS[eventType].connectionId === connectionId
  );
}

export function connectionEventsSummary(
  overview: SignalsOverviewWire | undefined,
  connectionId: SignalConnectionId
): string | undefined {
  const on = (overview?.events ?? []).filter(
    (event) => event.connection_id === connectionId && event.enabled
  );
  const [first] = on;
  if (first === undefined) return undefined;
  if (on.length === 1) return `${CONNECTION_EVENT_ROW_LABEL[first.event_type]} on`;
  return `${on.length} events on`;
}

export function automationsListeningToEvent<
  T extends Pick<Automation, "task_id" | "name" | "triggers">
>(automations: ReadonlyArray<T>, eventType: ConnectionEventType): ReadonlyArray<T> {
  return automations.filter((automation) =>
    automation.triggers.some(
      (trigger) => trigger.type === TRIGGER_TYPE.event && trigger.event_type === eventType
    )
  );
}

export function formatLastChecked(
  timestamp: SignalTimestampWire,
  nowMs: number = Date.now()
): string {
  if (timestamp.kind === SIGNAL_TIMESTAMP.none) return "Not checked yet";
  const at = Date.parse(timestamp.at);
  if (!Number.isFinite(at)) return "Not checked yet";
  const delta = Math.max(0, nowMs - at);
  if (delta < 10_000) return "Checked just now";
  if (delta < 60_000) return `Checked ${Math.floor(delta / 1000)} s ago`;
  if (delta < 3_600_000) return `Checked ${Math.floor(delta / 60_000)} min ago`;
  if (delta < 48 * 3_600_000) return `Checked ${Math.floor(delta / 3_600_000)} h ago`;
  return `Checked ${Math.floor(delta / 86_400_000)} d ago`;
}

export function formatNextPollClock(timestamp: SignalTimestampWire): string | undefined {
  if (timestamp.kind === SIGNAL_TIMESTAMP.none) return undefined;
  const at = Date.parse(timestamp.at);
  if (!Number.isFinite(at)) return undefined;
  return formatClock(at);
}

export function unscheduledPollMessage(
  source: SignalSourceStatusWire | undefined,
  nowMs: number = Date.now()
): string {
  if (source === undefined) {
    return "Couldn’t check right now. Try again shortly.";
  }
  if (source.last_error.kind === SIGNAL_LAST_ERROR.error) {
    if (source.last_error.error_kind === SIGNAL_ERROR_KIND.rateLimit) {
      const nextPoll = formatNextPollClock(source.next_poll);
      return nextPoll === undefined
        ? "Rate limit reached. Try again later."
        : `Rate limit reached. Next check at ${nextPoll}.`;
    }
    return source.last_error.message;
  }
  if (source.next_poll.kind === SIGNAL_TIMESTAMP.at) {
    const nextPollAt = Date.parse(source.next_poll.at);
    if (Number.isFinite(nextPollAt) && nextPollAt > nowMs) {
      const nextPoll = formatNextPollClock(source.next_poll);
      if (nextPoll !== undefined) {
        return `Waiting for cooldown. Next check at ${nextPoll}.`;
      }
    }
  }
  if (!source.connected) {
    return "Connection isn’t active. Reconnect and try again.";
  }
  if (!source.active) {
    return "Event watching is paused.";
  }
  return "Couldn’t check right now. Try again shortly.";
}

export function applySignalEventToggle(
  overview: SignalsOverviewWire,
  update: SignalEventToggleResponseWire
): SignalsOverviewWire {
  return {
    sources: overview.sources.map((source) =>
      source.source === update.source.source ? update.source : source
    ),
    events: overview.events.map((event) =>
      event.event_type === update.event.event_type ? update.event : event
    )
  };
}

export type ConnectionEventActionError =
  | { readonly kind: "toggle"; readonly message: string }
  | { readonly kind: "check"; readonly message: string };

export type ConnectionEventsBanner =
  | { readonly kind: "none" }
  | { readonly kind: "rate_limit"; readonly title: string; readonly message: string }
  | {
      readonly kind: "error";
      readonly title: string;
      readonly message: string;
      readonly retryable: boolean;
    };

export type ConnectionEventsFoot =
  | { readonly kind: "none" }
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "checked"; readonly label: string };

export interface ConnectionEventRowModel {
  readonly eventType: ConnectionEventType;
  readonly label: string;
  readonly enabled: boolean;
}

export interface ConnectionEventsViewModel {
  readonly source: SignalSourceStatusWire | undefined;
  readonly events: ReadonlyArray<ConnectionEventRowModel>;
  readonly meta: string;
  readonly switchesDisabled: boolean;
  readonly banner: ConnectionEventsBanner;
  readonly foot: ConnectionEventsFoot;
}

function sectionMeta(onCount: number, total: number, connectionDisabled: boolean): string {
  if (connectionDisabled || onCount === 0) return "Off";
  if (total === 1) return "On";
  return `${onCount} of ${total} on`;
}

function deriveBanner(input: {
  readonly connectionTitle: string;
  readonly source: SignalSourceStatusWire | undefined;
  readonly onCount: number;
  readonly effectiveAuthLapsed: boolean;
  readonly connectionDisabled: boolean;
  readonly actionError: ConnectionEventActionError | null;
}): ConnectionEventsBanner {
  if (input.actionError !== null) {
    return {
      kind: "error",
      title:
        input.actionError.kind === "check" ? "Couldn’t check for events" : "Couldn’t update events",
      message: input.actionError.message,
      retryable: input.actionError.kind === "check"
    };
  }
  if (
    input.connectionDisabled ||
    input.effectiveAuthLapsed ||
    input.onCount === 0 ||
    input.source === undefined ||
    input.source.last_error.kind !== SIGNAL_LAST_ERROR.error
  ) {
    return { kind: "none" };
  }
  if (input.source.last_error.error_kind === SIGNAL_ERROR_KIND.rateLimit) {
    const nextPoll = formatNextPollClock(input.source.next_poll);
    return {
      kind: "rate_limit",
      title: `Paused by ${input.connectionTitle}`,
      message:
        nextPoll === undefined
          ? "Rate limit reached."
          : `Rate limit reached. Next check at ${nextPoll}.`
    };
  }
  if (input.source.last_error.error_kind === SIGNAL_ERROR_KIND.auth) {
    return { kind: "none" };
  }
  if (input.source.last_error.error_kind === SIGNAL_ERROR_KIND.permission) {
    return {
      kind: "error",
      title: "Permission required",
      message: input.source.last_error.message,
      retryable: true
    };
  }
  return {
    kind: "error",
    title: "Couldn’t check for events",
    message: input.source.last_error.message,
    retryable: input.source.last_error.error_kind !== SIGNAL_ERROR_KIND.unavailable
  };
}

function deriveFoot(input: {
  readonly connectionTitle: string;
  readonly source: SignalSourceStatusWire | undefined;
  readonly onCount: number;
  readonly effectiveAuthLapsed: boolean;
  readonly connectionDisabled: boolean;
  readonly banner: ConnectionEventsBanner;
  readonly nowMs: number;
}): ConnectionEventsFoot {
  if (input.connectionDisabled) {
    return { kind: "note", text: `Paused while ${input.connectionTitle} is off.` };
  }
  if (input.effectiveAuthLapsed) {
    return { kind: "note", text: "Paused until you reconnect." };
  }
  if (input.onCount === 0 || input.banner.kind !== "none") {
    return { kind: "none" };
  }
  return {
    kind: "checked",
    label:
      input.source === undefined
        ? "Not checked yet"
        : formatLastChecked(input.source.last_fetched, input.nowMs)
  };
}

export function deriveConnectionEventsView(input: {
  readonly connectionId: SignalConnectionId;
  readonly connectionTitle: string;
  readonly overview: SignalsOverviewWire;
  readonly pendingToggles: Readonly<Partial<Record<ConnectionEventType, boolean>>>;
  readonly authLapsed: boolean;
  readonly connectionDisabled: boolean;
  readonly actionError: ConnectionEventActionError | null;
  readonly nowMs?: number;
}): ConnectionEventsViewModel {
  const source = input.overview.sources.find(
    (candidate) => candidate.connection_id === input.connectionId
  );
  const events: ReadonlyArray<ConnectionEventRowModel> = input.overview.events
    .filter((event) => event.connection_id === input.connectionId)
    .map((event) => ({
      eventType: event.event_type,
      label: CONNECTION_EVENT_ROW_LABEL[event.event_type],
      enabled: input.pendingToggles[event.event_type] ?? event.enabled
    }));
  const onCount = events.filter((event) => event.enabled).length;
  const effectiveAuthLapsed =
    input.authLapsed ||
    source?.status === SIGNAL_HEALTH_STATUS.authRequired ||
    (source?.last_error.kind === SIGNAL_LAST_ERROR.error &&
      source.last_error.error_kind === SIGNAL_ERROR_KIND.auth);
  const banner = deriveBanner({
    connectionTitle: input.connectionTitle,
    source,
    onCount,
    effectiveAuthLapsed,
    connectionDisabled: input.connectionDisabled,
    actionError: input.actionError
  });
  const foot = deriveFoot({
    connectionTitle: input.connectionTitle,
    source,
    onCount,
    effectiveAuthLapsed,
    connectionDisabled: input.connectionDisabled,
    banner,
    nowMs: input.nowMs ?? Date.now()
  });
  return {
    source,
    events,
    meta: sectionMeta(onCount, events.length, input.connectionDisabled),
    switchesDisabled: effectiveAuthLapsed || input.connectionDisabled,
    banner,
    foot
  };
}
