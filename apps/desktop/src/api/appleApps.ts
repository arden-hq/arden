import {
  APPLE_APP,
  APPLE_APP_CONTACTS_MODE,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_ROUTES,
  appleAppsDecoders,
  appleAppsRequests,
  type AppleApp,
  type AppleAppContactsMode,
  type AppleAppMode,
  type AppleAppModesUpdate,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import { apiDecoded } from "@/api/core";

export function buildAppleAppModeUpdate(app: AppleApp, mode: AppleAppMode): AppleAppModesUpdate {
  if (app === APPLE_APP.contacts) {
    const contactsMode: AppleAppContactsMode =
      mode === APPLE_APP_MODE.off ? APPLE_APP_CONTACTS_MODE.off : APPLE_APP_CONTACTS_MODE.read;
    return {
      kind: APPLE_APP_MODES_UPDATE.app,
      app: APPLE_APP.contacts,
      mode: contactsMode
    };
  }
  return {
    kind: APPLE_APP_MODES_UPDATE.app,
    app,
    mode
  };
}

export function mergeAppleAppModeState(
  current: AppleAppsStateWire | undefined,
  app: AppleApp,
  next: AppleAppsStateWire
): AppleAppsStateWire {
  if (current === undefined) return next;
  switch (app) {
    case APPLE_APP.calendar:
      return {
        modes: { ...current.modes, calendar: next.modes.calendar },
        status: next.status
      };
    case APPLE_APP.reminders:
      return {
        modes: { ...current.modes, reminders: next.modes.reminders },
        status: next.status
      };
    case APPLE_APP.contacts:
      return {
        modes: { ...current.modes, contacts: next.modes.contacts },
        status: next.status
      };
    case APPLE_APP.notes:
      return {
        modes: { ...current.modes, notes: next.modes.notes },
        status: next.status
      };
    case APPLE_APP.messages:
      return {
        modes: { ...current.modes, messages: next.modes.messages },
        status: next.status
      };
  }
}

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
