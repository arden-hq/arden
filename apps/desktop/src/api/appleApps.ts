import {
  APPLE_APPS_ROUTES,
  appleAppsDecoders,
  appleAppsRequests,
  type AppleAppModesUpdate,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import { apiDecoded } from "@/api/core";

export async function getAppleAppsState(
  options: { readonly refresh?: boolean } = {}
): Promise<AppleAppsStateWire> {
  const path = options.refresh ? `${APPLE_APPS_ROUTES.state}?refresh=1` : APPLE_APPS_ROUTES.state;
  return apiDecoded(path, appleAppsDecoders.state);
}

export async function updateAppleAppModes(
  update: AppleAppModesUpdate
): Promise<AppleAppsStateWire> {
  return apiDecoded(APPLE_APPS_ROUTES.modes, appleAppsDecoders.state, {
    method: "PUT",
    body: appleAppsRequests.updateModes(update)
  });
}
