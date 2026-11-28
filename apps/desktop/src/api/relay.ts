import {
  relayRequests,
  relayRoutes,
  type RelayPairOffer,
  type RelaySettingsPatch,
  type RelayStatus
} from "@arden-hq/protocol/relay";

import { apiJson } from "@/api/core";

export {
  RELAY_PAIR_REQUEST,
  RELAY_PRESENCE,
  RELAY_SETTING,
  type RelayPairOffer,
  type RelayPairRequest,
  type RelayStatus
} from "@arden-hq/protocol/relay";

export const getRelayStatusApi = (): Promise<RelayStatus> =>
  apiJson<RelayStatus>(relayRoutes.status);

export const createRelayPairOfferApi = (): Promise<RelayPairOffer> =>
  apiJson<RelayPairOffer>(relayRoutes.pair, { method: "POST", timeout: 15_000 });

export const decideRelayPairApi = (dev: string, allow: boolean): Promise<RelayStatus> =>
  apiJson<RelayStatus>(relayRoutes.decision, {
    method: "POST",
    body: relayRequests.decision({ dev, allow })
  });

export const removeRelayDeviceApi = (dev: string): Promise<RelayStatus> =>
  apiJson<RelayStatus>(relayRoutes.device(dev), { method: "DELETE" });

export const updateRelaySettingsApi = (patch: RelaySettingsPatch): Promise<RelayStatus> =>
  apiJson<RelayStatus>(relayRoutes.settings, {
    method: "PATCH",
    body: relayRequests.settings(patch)
  });
