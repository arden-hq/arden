import {
  SIGNAL_EVENT_SCOPE,
  signalDecoders,
  signalRequests,
  signalRoutes,
  type ConnectionEventType,
  type SignalEventScopeWire,
  type SignalEventToggleResponseWire,
  type SignalPollTriggerResponseWire,
  type SignalSource,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { apiDecoded } from "@/api/core";

export async function getSignalsOverview(): Promise<SignalsOverviewWire> {
  return apiDecoded(signalRoutes.overview, signalDecoders.overview);
}

export async function setSignalEventEnabled(input: {
  readonly eventType: ConnectionEventType;
  readonly enabled: boolean;
  readonly scope?: SignalEventScopeWire;
}): Promise<SignalEventToggleResponseWire> {
  return apiDecoded(signalRoutes.eventEnabled(input.eventType), signalDecoders.eventToggle, {
    method: "PUT",
    body: signalRequests.setEventEnabled({
      enabled: input.enabled,
      scope: input.scope ?? { kind: SIGNAL_EVENT_SCOPE.all }
    })
  });
}

export async function triggerSignalPoll(
  source: SignalSource
): Promise<SignalPollTriggerResponseWire> {
  return apiDecoded(signalRoutes.pollSource(source), signalDecoders.pollTrigger, {
    method: "POST"
  });
}
