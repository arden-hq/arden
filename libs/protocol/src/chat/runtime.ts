export const RUN_STATUS = {
  pending: "pending",
  running: "running",
  interrupted: "interrupted",
  error: "error",
  cancelled: "cancelled",
  completed: "completed"
} as const

export type RuntimeRunStatus = (typeof RUN_STATUS)[keyof typeof RUN_STATUS]

export const CONNECTION_STATE = {
  notConfigured: "not_configured",
  disabled: "disabled",
  authRequired: "auth_required",
  scopeRequired: "scope_required",
  degraded: "degraded"
} as const

export type ConnectionState = (typeof CONNECTION_STATE)[keyof typeof CONNECTION_STATE]

export const CONNECTION_ACTION = {
  oauth: "oauth",
  credentials: "credentials",
  enable: "enable",
  settings: "settings"
} as const

export type ConnectionAction = (typeof CONNECTION_ACTION)[keyof typeof CONNECTION_ACTION]
