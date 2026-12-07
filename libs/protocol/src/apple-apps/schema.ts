import { Schema } from "effect"

export const APPLE_APP = {
  calendar: "calendar",
  reminders: "reminders",
  contacts: "contacts",
  notes: "notes",
  messages: "messages"
} as const

export type AppleApp = (typeof APPLE_APP)[keyof typeof APPLE_APP]

export const APPLE_APP_MODE = {
  off: "off",
  read: "read",
  act: "act"
} as const

export type AppleAppMode = (typeof APPLE_APP_MODE)[keyof typeof APPLE_APP_MODE]

export const APPLE_APP_CONTACTS_MODE = {
  off: "off",
  read: "read"
} as const

export type AppleAppContactsMode =
  (typeof APPLE_APP_CONTACTS_MODE)[keyof typeof APPLE_APP_CONTACTS_MODE]

export const APPLE_APP_MODES_UPDATE = {
  all: "all",
  app: "app"
} as const

export const APPLE_APPS_STATUS = {
  unavailable: "unavailable",
  ready: "ready"
} as const

export const APPLE_APPS_UNAVAILABLE_REASON = {
  nonMacos: "non_macos",
  helperMissing: "helper_missing",
  probeFailed: "probe_failed"
} as const

export type AppleAppsUnavailableReason =
  (typeof APPLE_APPS_UNAVAILABLE_REASON)[keyof typeof APPLE_APPS_UNAVAILABLE_REASON]

export const APPLE_TCC_STATUS = {
  notAsked: "not_asked",
  restricted: "restricted",
  denied: "denied",
  granted: "granted",
  writeOnly: "write_only",
  unknown: "unknown"
} as const

export type AppleTccStatus = (typeof APPLE_TCC_STATUS)[keyof typeof APPLE_TCC_STATUS]

export const APPLE_FDA_STATUS = {
  granted: "granted",
  denied: "denied",
  notFound: "not_found",
  unknown: "unknown"
} as const

export type AppleFdaStatus = (typeof APPLE_FDA_STATUS)[keyof typeof APPLE_FDA_STATUS]

export const APPLE_AUTOMATION_STATUS = {
  granted: "granted",
  notAsked: "not_asked",
  denied: "denied",
  appNotRunning: "app_not_running",
  unknown: "unknown"
} as const

export type AppleAutomationStatus =
  (typeof APPLE_AUTOMATION_STATUS)[keyof typeof APPLE_AUTOMATION_STATUS]

export const AppleAppSchema = Schema.Literals(Object.values(APPLE_APP))
export const AppleAppModeSchema = Schema.Literals(Object.values(APPLE_APP_MODE))
export const AppleAppContactsModeSchema = Schema.Literals(Object.values(APPLE_APP_CONTACTS_MODE))
export const AppleAppsUnavailableReasonSchema = Schema.Literals(
  Object.values(APPLE_APPS_UNAVAILABLE_REASON)
)
export const AppleTccStatusSchema = Schema.Literals(Object.values(APPLE_TCC_STATUS))
export const AppleFdaStatusSchema = Schema.Literals(Object.values(APPLE_FDA_STATUS))
export const AppleAutomationStatusSchema = Schema.Literals(Object.values(APPLE_AUTOMATION_STATUS))

export const AppleAppModesSchema = Schema.Struct({
  calendar: AppleAppModeSchema,
  reminders: AppleAppModeSchema,
  contacts: AppleAppContactsModeSchema,
  notes: AppleAppModeSchema,
  messages: AppleAppModeSchema
})

export type AppleAppModes = typeof AppleAppModesSchema.Type

export const DEFAULT_APPLE_APP_MODES: AppleAppModes = Object.freeze({
  calendar: APPLE_APP_MODE.act,
  reminders: APPLE_APP_MODE.act,
  contacts: APPLE_APP_CONTACTS_MODE.read,
  notes: APPLE_APP_MODE.off,
  messages: APPLE_APP_MODE.off
})

export const AppleAppModesUpdateSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(APPLE_APP_MODES_UPDATE.all),
    modes: AppleAppModesSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPLE_APP_MODES_UPDATE.app),
    app: Schema.Literals([
      APPLE_APP.calendar,
      APPLE_APP.reminders,
      APPLE_APP.notes,
      APPLE_APP.messages
    ]),
    mode: AppleAppModeSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPLE_APP_MODES_UPDATE.app),
    app: Schema.Literal(APPLE_APP.contacts),
    mode: AppleAppContactsModeSchema
  })
])

export type AppleAppModesUpdate = typeof AppleAppModesUpdateSchema.Type

export const AppleProtectedAppStatusSchema = Schema.Struct({
  read_sqlite: AppleFdaStatusSchema,
  automation: AppleAutomationStatusSchema
})

export type AppleProtectedAppStatus = typeof AppleProtectedAppStatusSchema.Type

export const AppleAppsLiveStatusSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(APPLE_APPS_STATUS.unavailable),
    reason: AppleAppsUnavailableReasonSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(APPLE_APPS_STATUS.ready),
    checked_at: Schema.String,
    full_disk_access: AppleFdaStatusSchema,
    calendar: AppleTccStatusSchema,
    reminders: AppleTccStatusSchema,
    contacts: AppleTccStatusSchema,
    notes: AppleProtectedAppStatusSchema,
    messages: AppleProtectedAppStatusSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export type AppleAppsLiveStatus = typeof AppleAppsLiveStatusSchema.Type

export const AppleAppsStateWireSchema = Schema.Struct({
  modes: AppleAppModesSchema,
  status: AppleAppsLiveStatusSchema
})

export type AppleAppsStateWire = typeof AppleAppsStateWireSchema.Type

export const applyAppleAppModesUpdate = (
  current: AppleAppModes,
  update: AppleAppModesUpdate
): AppleAppModes => {
  if (update.kind === APPLE_APP_MODES_UPDATE.all) return update.modes
  switch (update.app) {
    case APPLE_APP.calendar:
      return { ...current, calendar: update.mode }
    case APPLE_APP.reminders:
      return { ...current, reminders: update.mode }
    case APPLE_APP.contacts:
      return { ...current, contacts: update.mode }
    case APPLE_APP.notes:
      return { ...current, notes: update.mode }
    case APPLE_APP.messages:
      return { ...current, messages: update.mode }
  }
}
