import {
  relayDecoders,
  relayRequests,
  relayRoutes,
  type RelayPairOffer,
  type RelaySettingsPatch,
  type RelayStatus
} from "@arden-hq/protocol/relay";

import { apiDecoded } from "@/api/core";

export {
  RELAY_PAIR_REQUEST,
  RELAY_PRESENCE,
  RELAY_SETTING,
  type RelayPairOffer,
  type RelayPairRequest,
  type RelayStatus
} from "@arden-hq/protocol/relay";

export const getRelayStatusApi = (): Promise<RelayStatus> =>
  apiDecoded(relayRoutes.status, relayDecoders.status);

export const createRelayPairOfferApi = (): Promise<RelayPairOffer> =>
  apiDecoded(relayRoutes.pair, relayDecoders.offer, { method: "POST", timeout: 15_000 });

export const decideRelayPairApi = (dev: string, allow: boolean): Promise<RelayStatus> =>
  apiDecoded(relayRoutes.decision, relayDecoders.status, {
    method: "POST",
    body: relayRequests.decision({ dev, allow })
  });

export const removeRelayDeviceApi = (dev: string): Promise<RelayStatus> =>
  apiDecoded(relayRoutes.device(dev), relayDecoders.status, { method: "DELETE" });

export const updateRelaySettingsApi = (patch: RelaySettingsPatch): Promise<RelayStatus> =>
  apiDecoded(relayRoutes.settings, relayDecoders.status, {
    method: "PATCH",
    body: relayRequests.settings(patch)
  });
