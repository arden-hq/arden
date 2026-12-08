export const APP_SETTINGS_TAB = {
  integrations: "integrations",
  models: "models",
  usage: "usage",
  tools: "tools",
  skills: "skills",
  permissions: "permissions",
  appearance: "appearance",
  storage: "storage",
  archive: "archive",
  iphone: "iphone",
  advanced: "advanced",
  vault: "vault"
} as const

export type AppSettingsTabId = (typeof APP_SETTINGS_TAB)[keyof typeof APP_SETTINGS_TAB]

export const APP_SETTINGS_TAB_LABELS: Readonly<Record<AppSettingsTabId, string>> = {
  integrations: "Connections",
  models: "Models",
  usage: "Usage",
  tools: "Tools",
  skills: "Skills",
  permissions: "Permissions",
  appearance: "Appearance",
  storage: "Storage",
  archive: "Archive",
  iphone: "iPhone",
  advanced: "Advanced",
  vault: "Vault"
}

export const APP_SETTINGS_TAB_ALIASES: Readonly<Record<string, AppSettingsTabId>> = {
  connections: APP_SETTINGS_TAB.integrations
}

export const APP_SETTINGS_TARGET = {
  gmail: "gmail",
  gmailEvents: "gmail-events",
  googleCalendar: "google-calendar",
  googleCalendarEvents: "google-calendar-events",
  googleDrive: "google-drive",
  googleClient: "google-client",
  appleApps: "apple-apps",
  appleCalendar: "apple-calendar",
  appleReminders: "apple-reminders",
  appleContacts: "apple-contacts",
  appleNotes: "apple-notes",
  appleMessages: "apple-messages",
  appleMessagesEvents: "apple-messages-events",
  github: "github",
  githubEvents: "github-events",
  gitlab: "gitlab",
  gitlabEvents: "gitlab-events",
  linear: "linear",
  linearEvents: "linear-events",
  sentry: "sentry",
  sentryEvents: "sentry-events",
  vercel: "vercel",
  vercelEvents: "vercel-events",
  stripe: "stripe",
  stripeEvents: "stripe-events",
  slack: "slack",
  notion: "notion",
  cloudflare: "cloudflare",
  posthog: "posthog",
  supabase: "supabase",
  granola: "granola",
  addConnection: "add-connection",
  appearanceTheme: "appearance-theme",
  appearanceNotifications: "appearance-notifications",
  appearanceLinks: "appearance-links",
  appearanceUpdates: "appearance-updates",
  modelsProviders: "models-providers",
  modelsDefaults: "models-defaults",
  modelsVoice: "models-voice",
  advancedSubagents: "advanced-subagents",
  advancedBackground: "advanced-background",
  permissionsComputerControl: "permissions-computer-control",
  permissionsImages: "permissions-images",
  vaultPasswords: "vault-passwords",
  vaultKeys: "vault-keys",
  vaultCards: "vault-cards",
  vaultContact: "vault-contact",
  iphonePairing: "iphone-pairing",
  usageLimits: "usage-limits",
  usageTopChats: "usage-top-chats",
  usageBackground: "usage-background",
  storageSpace: "storage-space",
  storageTidying: "storage-tidying",
  archiveChats: "archive-chats"
} as const

export type AppSettingsTargetId = (typeof APP_SETTINGS_TARGET)[keyof typeof APP_SETTINGS_TARGET]

export interface AppSettingsTargetMeta {
  readonly id: AppSettingsTargetId
  readonly tab: AppSettingsTabId
  readonly label: string
  readonly section: string
}

const target = (
  id: AppSettingsTargetId,
  tab: AppSettingsTabId,
  label: string,
  section: string
): AppSettingsTargetMeta => ({ id, tab, label, section })

export const APP_SETTINGS_TARGETS: Readonly<Record<AppSettingsTargetId, AppSettingsTargetMeta>> = {
  gmail: target("gmail", "integrations", "Gmail", "Connections"),
  "gmail-events": target("gmail-events", "integrations", "Gmail events", "Connections › Gmail"),
  "google-calendar": target("google-calendar", "integrations", "Google Calendar", "Connections"),
  "google-calendar-events": target(
    "google-calendar-events",
    "integrations",
    "Google Calendar events",
    "Connections › Google Calendar"
  ),
  "google-drive": target("google-drive", "integrations", "Google Drive", "Connections"),
  "google-client": target("google-client", "integrations", "Google sign-in", "Connections"),
  "apple-apps": target("apple-apps", "integrations", "Apple apps", "Connections"),
  "apple-calendar": target(
    "apple-calendar",
    "integrations",
    "Apple Calendar",
    "Connections › Apple apps"
  ),
  "apple-reminders": target(
    "apple-reminders",
    "integrations",
    "Apple Reminders",
    "Connections › Apple apps"
  ),
  "apple-contacts": target(
    "apple-contacts",
    "integrations",
    "Apple Contacts",
    "Connections › Apple apps"
  ),
  "apple-notes": target("apple-notes", "integrations", "Apple Notes", "Connections › Apple apps"),
  "apple-messages": target(
    "apple-messages",
    "integrations",
    "Apple Messages",
    "Connections › Apple apps"
  ),
  "apple-messages-events": target(
    "apple-messages-events",
    "integrations",
    "Watch for new messages",
    "Connections › Apple apps"
  ),
  github: target("github", "integrations", "GitHub", "Connections"),
  "github-events": target("github-events", "integrations", "GitHub events", "Connections › GitHub"),
  gitlab: target("gitlab", "integrations", "GitLab", "Connections"),
  "gitlab-events": target("gitlab-events", "integrations", "GitLab events", "Connections › GitLab"),
  linear: target("linear", "integrations", "Linear", "Connections"),
  "linear-events": target("linear-events", "integrations", "Linear events", "Connections › Linear"),
  sentry: target("sentry", "integrations", "Sentry", "Connections"),
  "sentry-events": target("sentry-events", "integrations", "Sentry events", "Connections › Sentry"),
  vercel: target("vercel", "integrations", "Vercel", "Connections"),
  "vercel-events": target("vercel-events", "integrations", "Vercel events", "Connections › Vercel"),
  stripe: target("stripe", "integrations", "Stripe", "Connections"),
  "stripe-events": target("stripe-events", "integrations", "Stripe events", "Connections › Stripe"),
  slack: target("slack", "integrations", "Slack", "Connections"),
  notion: target("notion", "integrations", "Notion", "Connections"),
  cloudflare: target("cloudflare", "integrations", "Cloudflare", "Connections"),
  posthog: target("posthog", "integrations", "PostHog", "Connections"),
  supabase: target("supabase", "integrations", "Supabase", "Connections"),
  granola: target("granola", "integrations", "Granola", "Connections"),
  "add-connection": target("add-connection", "integrations", "Add a connection", "Connections"),
  "appearance-theme": target("appearance-theme", "appearance", "Look", "Appearance"),
  "appearance-notifications": target(
    "appearance-notifications",
    "appearance",
    "Notifications",
    "Appearance"
  ),
  "appearance-links": target("appearance-links", "appearance", "Links and shortcuts", "Appearance"),
  "appearance-updates": target("appearance-updates", "appearance", "Updates", "Appearance"),
  "models-providers": target("models-providers", "models", "Providers", "Models"),
  "models-defaults": target("models-defaults", "models", "Default models", "Models"),
  "models-voice": target("models-voice", "models", "Voice & Aside", "Models"),
  "advanced-subagents": target("advanced-subagents", "advanced", "Sub-agents", "Advanced"),
  "advanced-background": target("advanced-background", "advanced", "Background work", "Advanced"),
  "permissions-computer-control": target(
    "permissions-computer-control",
    "permissions",
    "Computer control",
    "Permissions"
  ),
  "permissions-images": target(
    "permissions-images",
    "permissions",
    "Images that show by themselves",
    "Permissions"
  ),
  "vault-passwords": target("vault-passwords", "vault", "Passwords", "Vault"),
  "vault-keys": target("vault-keys", "vault", "Keys", "Vault"),
  "vault-cards": target("vault-cards", "vault", "Cards", "Vault"),
  "vault-contact": target("vault-contact", "vault", "Contact details", "Vault"),
  "iphone-pairing": target("iphone-pairing", "iphone", "iPhone pairing", "iPhone"),
  "usage-limits": target("usage-limits", "usage", "Plan and credits", "Usage"),
  "usage-top-chats": target("usage-top-chats", "usage", "Top chats", "Usage"),
  "usage-background": target("usage-background", "usage", "Background work usage", "Usage"),
  "storage-space": target("storage-space", "storage", "Space used", "Storage"),
  "storage-tidying": target("storage-tidying", "storage", "Automatic tidying", "Storage"),
  "archive-chats": target("archive-chats", "archive", "Archived chats", "Archive")
}

export const APP_SETTINGS_TARGET_ALIASES: Readonly<Record<string, AppSettingsTargetId>> = {
  calendar: "google-calendar",
  "calendar-events": "google-calendar-events",
  drive: "google-drive",
  email: "gmail",
  "email-events": "gmail-events",
  imessage: "apple-messages",
  "imessage-events": "apple-messages-events",
  messages: "apple-messages",
  "messages-events": "apple-messages-events",
  notifications: "appearance-notifications",
  theme: "appearance-theme",
  updates: "appearance-updates",
  "plan-limits": "usage-limits",
  providers: "models-providers",
  "default-models": "models-defaults",
  voice: "models-voice",
  subagents: "advanced-subagents",
  "sub-agents": "advanced-subagents",
  "background-work": "advanced-background",
  "computer-control": "permissions-computer-control",
  passwords: "vault-passwords",
  keys: "vault-keys",
  cards: "vault-cards",
  tidying: "storage-tidying"
}

const SETTINGS_TAB_SET: ReadonlySet<string> = new Set<string>(Object.values(APP_SETTINGS_TAB))
const SETTINGS_TARGET_SET: ReadonlySet<string> = new Set<string>(Object.values(APP_SETTINGS_TARGET))

export const isAppSettingsTab = (tab: string): tab is AppSettingsTabId => SETTINGS_TAB_SET.has(tab)

export const isAppSettingsTarget = (raw: string): raw is AppSettingsTargetId =>
  SETTINGS_TARGET_SET.has(raw)

export const resolveSettingsTab = (raw: string): AppSettingsTabId | null => {
  const normalized = raw.toLowerCase()
  if (isAppSettingsTab(normalized)) return normalized
  if (!Object.hasOwn(APP_SETTINGS_TAB_ALIASES, normalized)) return null
  return APP_SETTINGS_TAB_ALIASES[normalized] ?? null
}

export const resolveSettingsTarget = (raw: string): AppSettingsTargetMeta | null => {
  const normalized = raw.toLowerCase()
  if (isAppSettingsTarget(normalized)) return APP_SETTINGS_TARGETS[normalized]
  if (!Object.hasOwn(APP_SETTINGS_TARGET_ALIASES, normalized)) return null
  const aliased = APP_SETTINGS_TARGET_ALIASES[normalized]
  return aliased === undefined ? null : APP_SETTINGS_TARGETS[aliased]
}

export const settingsTargetMeta = (id: AppSettingsTargetId): AppSettingsTargetMeta =>
  APP_SETTINGS_TARGETS[id]
