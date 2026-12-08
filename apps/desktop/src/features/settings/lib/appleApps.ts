import {
  APPLE_APP,
  APPLE_APP_CONTACTS_MODE,
  APPLE_APP_IDS,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  appleAppSupportsAct,
  type AppleApp,
  type AppleAppContactsMode,
  type AppleAppMode,
  type AppleAppModes,
  type AppleAppModesUpdate,
  type AppleAppsLiveStatus,
  type AppleAppsStateWire,
  type AppleFdaStatus,
  type AppleTccStatus
} from "@arden-hq/protocol/apple-apps";
import {
  CONNECTION_EVENT_TYPE,
  SIGNAL_SOURCE,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { formatLastChecked } from "@/features/settings/lib/connectionEvents";

export const APPLE_APPS_QUERY_KEY = ["apple-apps"] as const;

export interface AppleAppMeta {
  readonly id: AppleApp;
  readonly title: string;
  readonly searchTerms: ReadonlyArray<string>;
}

export const APPLE_APP_META: Record<AppleApp, AppleAppMeta> = {
  calendar: {
    id: APPLE_APP.calendar,
    title: "Calendar",
    searchTerms: ["apple", "calendar", "events"]
  },
  reminders: {
    id: APPLE_APP.reminders,
    title: "Reminders",
    searchTerms: ["apple", "reminders", "tasks"]
  },
  contacts: {
    id: APPLE_APP.contacts,
    title: "Contacts",
    searchTerms: ["apple", "contacts", "address book"]
  },
  notes: {
    id: APPLE_APP.notes,
    title: "Notes",
    searchTerms: ["apple", "notes"]
  },
  messages: {
    id: APPLE_APP.messages,
    title: "Messages",
    searchTerms: ["apple", "messages", "imessage", "new message"]
  }
};

export interface AppleAppModeOption<T extends AppleAppMode = AppleAppMode> {
  readonly value: T;
  readonly label: string;
}

export const APPLE_APP_FULL_MODE_OPTIONS: ReadonlyArray<AppleAppModeOption<AppleAppMode>> = [
  { value: APPLE_APP_MODE.off, label: "Off" },
  { value: APPLE_APP_MODE.read, label: "Read only" },
  { value: APPLE_APP_MODE.act, label: "Read and act" }
];

export const APPLE_APP_CONTACTS_MODE_OPTIONS: ReadonlyArray<
  AppleAppModeOption<AppleAppContactsMode>
> = [
  { value: APPLE_APP_CONTACTS_MODE.off, label: "Off" },
  { value: APPLE_APP_CONTACTS_MODE.read, label: "Read only" }
];

export function appleAppModeOptions(app: AppleApp): ReadonlyArray<AppleAppModeOption> {
  return appleAppSupportsAct(app) ? APPLE_APP_FULL_MODE_OPTIONS : APPLE_APP_CONTACTS_MODE_OPTIONS;
}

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

export function filterAppleApps(needle: string): ReadonlyArray<AppleApp> {
  const normalized = needle.trim().toLowerCase();
  if (normalized === "") return APPLE_APP_IDS;
  return APPLE_APP_IDS.filter((id) => {
    const meta = APPLE_APP_META[id];
    return [meta.id, meta.title, ...meta.searchTerms].join(" ").toLowerCase().includes(normalized);
  });
}

export type AppleAppsSectionVisibility =
  | { readonly kind: "hidden" }
  | {
      readonly kind: "unavailable";
      readonly reason: "helper_missing";
      readonly matchedCount: number;
    }
  | { readonly kind: "apps"; readonly apps: ReadonlyArray<AppleApp> };

export function deriveAppleAppsVisibility(
  state: AppleAppsStateWire | undefined,
  needle: string
): AppleAppsSectionVisibility {
  if (
    state?.status.kind === APPLE_APPS_STATUS.unavailable &&
    state.status.reason === APPLE_APPS_UNAVAILABLE_REASON.nonMacos
  ) {
    return { kind: "hidden" };
  }
  const apps = filterAppleApps(needle);
  if (apps.length === 0) return { kind: "hidden" };
  if (
    state?.status.kind === APPLE_APPS_STATUS.unavailable &&
    state.status.reason === APPLE_APPS_UNAVAILABLE_REASON.helperMissing
  ) {
    return {
      kind: "unavailable",
      reason: APPLE_APPS_UNAVAILABLE_REASON.helperMissing,
      matchedCount: 1
    };
  }
  return { kind: "apps", apps };
}

export type AppleAppsFdaBanner =
  | { readonly kind: "none" }
  | { readonly kind: "missing"; readonly title: string; readonly message: string }
  | { readonly kind: "reopen"; readonly title: string; readonly message: string };

export interface AppleAppRowViewModel {
  readonly id: AppleApp;
  readonly title: string;
  readonly mode: AppleAppMode;
  readonly options: ReadonlyArray<AppleAppModeOption>;
  readonly detail: string | undefined;
}

export type AppleMessagesFdaState = "granted" | "missing" | "reopen" | "unknown";

export interface AppleMessagesEventViewModel {
  readonly visible: boolean;
  readonly fdaState: AppleMessagesFdaState;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly paused: boolean;
  readonly tag: string | undefined;
  readonly canCheckNow: boolean;
}

export interface AppleAppsViewModel {
  readonly visibility: AppleAppsSectionVisibility;
  readonly activeCount: number;
  readonly meta: string;
  readonly probeFailed: boolean;
  readonly fdaBanner: AppleAppsFdaBanner;
  readonly rows: ReadonlyArray<AppleAppRowViewModel>;
  readonly messagesEvent: AppleMessagesEventViewModel;
}

function appMissingFda(readSqlite: AppleFdaStatus, overallFda: AppleFdaStatus): boolean {
  if (readSqlite === APPLE_FDA_STATUS.granted) return false;
  if (readSqlite === APPLE_FDA_STATUS.denied) return true;
  if (overallFda === APPLE_FDA_STATUS.granted) return false;
  return overallFda === APPLE_FDA_STATUS.denied || readSqlite === APPLE_FDA_STATUS.unknown;
}

function tccDetail(tcc: AppleTccStatus): string | undefined {
  if (tcc === APPLE_TCC_STATUS.denied || tcc === APPLE_TCC_STATUS.restricted) {
    return "Not allowed in macOS. Turn it on in System Settings → Privacy & Security.";
  }
  return undefined;
}

function fdaMissingMessage(notesMissing: boolean, messagesMissing: boolean): string {
  if (notesMissing && messagesMissing) {
    return "Turn on Full Disk Access for Arden to read Notes and Messages.";
  }
  if (notesMissing) return "Turn on Full Disk Access for Arden to read Notes.";
  return "Turn on Full Disk Access for Arden to read Messages.";
}

function resolveContactsMode(
  current: AppleAppContactsMode,
  pending: AppleAppMode | undefined
): AppleAppContactsMode {
  if (pending === undefined) return current;
  return pending === APPLE_APP_MODE.off
    ? APPLE_APP_CONTACTS_MODE.off
    : APPLE_APP_CONTACTS_MODE.read;
}

function effectiveModes(
  modes: AppleAppModes,
  pending: Readonly<Partial<Record<AppleApp, AppleAppMode>>>
): AppleAppModes {
  return {
    calendar: pending.calendar ?? modes.calendar,
    reminders: pending.reminders ?? modes.reminders,
    contacts: resolveContactsMode(modes.contacts, pending.contacts),
    notes: pending.notes ?? modes.notes,
    messages: pending.messages ?? modes.messages
  };
}

function rowDetail(input: {
  readonly app: AppleApp;
  readonly mode: AppleAppMode;
  readonly status: AppleAppsLiveStatus;
}): string | undefined {
  if (input.mode === APPLE_APP_MODE.off) return undefined;
  if (input.status.kind !== APPLE_APPS_STATUS.ready) return undefined;
  switch (input.app) {
    case APPLE_APP.calendar:
      return tccDetail(input.status.calendar);
    case APPLE_APP.reminders:
      return tccDetail(input.status.reminders);
    case APPLE_APP.contacts:
      return tccDetail(input.status.contacts);
    case APPLE_APP.notes:
      if (
        input.mode === APPLE_APP_MODE.act &&
        input.status.notes.automation === APPLE_AUTOMATION_STATUS.denied
      ) {
        return "Automation isn’t allowed in macOS.";
      }
      return undefined;
    case APPLE_APP.messages:
      if (
        input.mode === APPLE_APP_MODE.act &&
        input.status.messages.automation === APPLE_AUTOMATION_STATUS.denied
      ) {
        return "Automation isn’t allowed in macOS.";
      }
      return undefined;
  }
}

function deriveMessagesEvent(input: {
  readonly messagesVisible: boolean;
  readonly messagesMode: AppleAppMode;
  readonly status: AppleAppsLiveStatus;
  readonly messagesMissingFda: boolean;
  readonly fdaPendingReopen: boolean;
  readonly signalsOverview: SignalsOverviewWire | undefined;
  readonly pendingMessagesEvent: boolean | undefined;
  readonly nowMs: number;
}): AppleMessagesEventViewModel {
  const visible = input.messagesVisible && input.messagesMode !== APPLE_APP_MODE.off;
  let fdaState: AppleMessagesFdaState = "unknown";
  if (input.status.kind === APPLE_APPS_STATUS.ready) {
    if (input.messagesMissingFda) {
      fdaState = input.fdaPendingReopen ? "reopen" : "missing";
    } else {
      fdaState = "granted";
    }
  }
  const source = input.signalsOverview?.sources.find(
    (candidate) => candidate.source === SIGNAL_SOURCE.imessage
  );
  const event = input.signalsOverview?.events.find(
    (candidate) => candidate.event_type === CONNECTION_EVENT_TYPE.imessageReceived
  );
  const enabled = input.pendingMessagesEvent ?? event?.enabled ?? false;
  const fdaGranted = fdaState === "granted";
  const checked = fdaGranted && enabled;
  const disabled = !fdaGranted;

  let tag: string | undefined;
  if (checked) {
    tag =
      source === undefined
        ? "Not checked yet"
        : formatLastChecked(source.last_fetched, input.nowMs);
  }

  return {
    visible,
    fdaState,
    checked,
    disabled,
    paused: !checked,
    tag,
    canCheckNow: checked && source !== undefined
  };
}

export function deriveAppleAppsView(input: {
  readonly state: AppleAppsStateWire;
  readonly pendingModes?: Readonly<Partial<Record<AppleApp, AppleAppMode>>>;
  readonly needle?: string;
  readonly fdaPendingReopen?: boolean;
  readonly signalsOverview?: SignalsOverviewWire | undefined;
  readonly pendingMessagesEvent?: boolean | undefined;
  readonly nowMs?: number;
}): AppleAppsViewModel {
  const modes = effectiveModes(input.state.modes, input.pendingModes ?? {});
  const visibility = deriveAppleAppsVisibility(input.state, input.needle ?? "");
  const activeCount = APPLE_APP_IDS.filter((id) => modes[id] !== APPLE_APP_MODE.off).length;
  const meta = activeCount === 0 ? "Off" : `${activeCount} of ${APPLE_APP_IDS.length} on`;
  const fdaPendingReopen = input.fdaPendingReopen ?? false;
  const readyStatus =
    input.state.status.kind === APPLE_APPS_STATUS.ready ? input.state.status : undefined;
  const notesMissingFda =
    readyStatus !== undefined &&
    modes.notes !== APPLE_APP_MODE.off &&
    appMissingFda(readyStatus.notes.read_sqlite, readyStatus.full_disk_access);
  const messagesMissingFda =
    readyStatus !== undefined &&
    modes.messages !== APPLE_APP_MODE.off &&
    appMissingFda(readyStatus.messages.read_sqlite, readyStatus.full_disk_access);

  let fdaBanner: AppleAppsFdaBanner = { kind: "none" };
  if (notesMissingFda || messagesMissingFda) {
    fdaBanner = fdaPendingReopen
      ? {
          kind: "reopen",
          title: "Restart Arden to finish",
          message: "macOS applies Full Disk Access after Arden restarts."
        }
      : {
          kind: "missing",
          title: "Full Disk Access needed",
          message: fdaMissingMessage(notesMissingFda, messagesMissingFda)
        };
  }

  const visibleApps = visibility.kind === "apps" ? visibility.apps : [];
  const rows: ReadonlyArray<AppleAppRowViewModel> = visibleApps.map((id) => ({
    id,
    title: APPLE_APP_META[id].title,
    mode: modes[id],
    options: appleAppModeOptions(id),
    detail: rowDetail({
      app: id,
      mode: modes[id],
      status: input.state.status
    })
  }));

  const messagesEvent = deriveMessagesEvent({
    messagesVisible: visibleApps.includes(APPLE_APP.messages),
    messagesMode: modes.messages,
    status: input.state.status,
    messagesMissingFda,
    fdaPendingReopen,
    signalsOverview: input.signalsOverview,
    pendingMessagesEvent: input.pendingMessagesEvent,
    nowMs: input.nowMs ?? Date.now()
  });

  return {
    visibility,
    activeCount,
    meta,
    probeFailed:
      input.state.status.kind === APPLE_APPS_STATUS.unavailable &&
      input.state.status.reason === APPLE_APPS_UNAVAILABLE_REASON.probeFailed,
    fdaBanner,
    rows,
    messagesEvent
  };
}
