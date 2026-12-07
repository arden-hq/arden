import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  APPLE_APP,
  APPLE_APP_CONTACTS_MODE,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  AppleAppModesSchema,
  AppleAppModesUpdateSchema,
  AppleAppsStateWireSchema,
  applyAppleAppModesUpdate,
  DEFAULT_APPLE_APP_MODES,
  type AppleApp,
  type AppleAppContactsMode,
  type AppleAppMode,
  type AppleAppModes,
  type AppleAppModesUpdate,
  type AppleAppsLiveStatus,
  type AppleAppsStateWire,
  type AppleAppsUnavailableReason,
  type AppleAutomationStatus,
  type AppleFdaStatus,
  type AppleProtectedAppStatus,
  type AppleTccStatus
} from "./schema.js"

export {
  APPLE_APP,
  APPLE_APP_CONTACTS_MODE,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  applyAppleAppModesUpdate,
  DEFAULT_APPLE_APP_MODES
}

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
}

export const APPLE_APP_IDS: ReadonlyArray<AppleApp> = [
  APPLE_APP.calendar,
  APPLE_APP.reminders,
  APPLE_APP.contacts,
  APPLE_APP.notes,
  APPLE_APP.messages
]

export const APPLE_APPS_ROUTES = {
  state: "/apple-apps",
  modes: "/apple-apps/modes"
} as const

export type AppleAppsRoute = (typeof APPLE_APPS_ROUTES)[keyof typeof APPLE_APPS_ROUTES]

export const appleAppSupportsAct = (app: AppleApp): boolean => app !== APPLE_APP.contacts

export const appleAppsDecoders = {
  state: decoderFor(AppleAppsStateWireSchema, "Invalid Apple apps state"),
  modes: decoderFor(AppleAppModesSchema, "Invalid Apple app modes")
} as const

export const appleAppsRequests = {
  updateModes: strictEncoderFor(AppleAppModesUpdateSchema, "Invalid Apple app modes update request")
} as const
