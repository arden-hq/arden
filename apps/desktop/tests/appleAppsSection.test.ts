import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
  DEFAULT_APPLE_APP_MODES,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import {
  CONNECTION_EVENT_TYPE,
  SIGNAL_CONNECTION_ID,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_SOURCE,
  SIGNAL_TIMESTAMP,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import {
  appleAppModeOptions,
  buildAppleAppModeUpdate,
  deriveAppleAppsView,
  deriveAppleAppsVisibility,
  filterAppleApps
} from "@/features/settings/lib/appleApps";

const ORIGINAL_FETCH = globalThis.fetch;

interface CapturedRequest {
  readonly method: string;
  readonly pathWithQuery: string;
  readonly body: string | null;
}

const requests: CapturedRequest[] = [];
const replies = new Map<string, unknown>();

const readyStateWithoutFda: AppleAppsStateWire = {
  modes: DEFAULT_APPLE_APP_MODES,
  status: {
    kind: APPLE_APPS_STATUS.ready,
    checked_at: "2026-12-08T10:00:00.000Z",
    full_disk_access: APPLE_FDA_STATUS.denied,
    calendar: APPLE_TCC_STATUS.granted,
    reminders: APPLE_TCC_STATUS.granted,
    contacts: APPLE_TCC_STATUS.granted,
    notes: {
      read_sqlite: APPLE_FDA_STATUS.denied,
      automation: APPLE_AUTOMATION_STATUS.notAsked
    },
    messages: {
      read_sqlite: APPLE_FDA_STATUS.denied,
      automation: APPLE_AUTOMATION_STATUS.notAsked
    }
  }
};

const readyStateWithFda: AppleAppsStateWire = {
  modes: {
    ...DEFAULT_APPLE_APP_MODES,
    notes: APPLE_APP_MODE.read,
    messages: APPLE_APP_MODE.act
  },
  status: {
    kind: APPLE_APPS_STATUS.ready,
    checked_at: "2026-12-08T10:00:00.000Z",
    full_disk_access: APPLE_FDA_STATUS.granted,
    calendar: APPLE_TCC_STATUS.granted,
    reminders: APPLE_TCC_STATUS.granted,
    contacts: APPLE_TCC_STATUS.granted,
    notes: {
      read_sqlite: APPLE_FDA_STATUS.granted,
      automation: APPLE_AUTOMATION_STATUS.granted
    },
    messages: {
      read_sqlite: APPLE_FDA_STATUS.granted,
      automation: APPLE_AUTOMATION_STATUS.granted
    }
  }
};

function makeSignalsOverview(enabled: boolean): SignalsOverviewWire {
  return {
    sources: [
      {
        source: SIGNAL_SOURCE.imessage,
        connection_id: SIGNAL_CONNECTION_ID.appleMessages,
        label: "Messages",
        brand: "apple-messages",
        connected: true,
        active: enabled,
        status: enabled ? SIGNAL_HEALTH_STATUS.healthy : SIGNAL_HEALTH_STATUS.paused,
        last_fetched: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:01:48.000Z" },
        next_poll: { kind: SIGNAL_TIMESTAMP.none },
        consecutive_failures: 0,
        last_error: { kind: SIGNAL_LAST_ERROR.none },
        targets: []
      }
    ],
    events: [
      {
        event_type: CONNECTION_EVENT_TYPE.imessageReceived,
        connection_id: SIGNAL_CONNECTION_ID.appleMessages,
        signal_source: SIGNAL_SOURCE.imessage,
        kind: "item",
        label: "New message",
        enabled,
        default_enabled: false,
        available: true,
        updated: { kind: SIGNAL_TIMESTAMP.none },
        account_overrides: []
      }
    ]
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(window, "ardenDesktop", {
    service: {
      access: async () => ({
        status: "ready",
        serverUrl: "http://127.0.0.1:41998",
        capability: "test-capability"
      }),
      state: async () => ({
        status: "ready",
        revision: 1,
        suspended: false,
        detail: null,
        migration: null
      }),
      onState: () => () => {}
    }
  });
  Reflect.set(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = input instanceof Request ? input.method : (init?.method ?? "GET");
    const body = typeof init?.body === "string" ? init.body : null;
    const path = url.pathname.replace(/^\/api/, "");
    const pathWithQuery = `${path}${url.search}`;
    requests.push({ method, pathWithQuery, body });
    const reply = replies.get(`${method} ${pathWithQuery}`) ?? replies.get(`${method} ${path}`);
    return new Response(JSON.stringify(reply ?? null), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  });
});

afterAll(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  Reflect.deleteProperty(window, "ardenDesktop");
  await GlobalRegistrator.unregister();
});

const { getAppleAppsState, updateAppleAppModes } = await import("@/api/appleApps");

describe("appleApps api client", () => {
  test("decodes GET /apple-apps with and without refresh query", async () => {
    replies.set("GET /apple-apps", readyStateWithoutFda);
    replies.set("GET /apple-apps?refresh=1", readyStateWithFda);
    requests.length = 0;

    const cached = await getAppleAppsState();
    const refreshed = await getAppleAppsState({ refresh: true });

    expect(cached).toEqual(readyStateWithoutFda);
    expect(refreshed).toEqual(readyStateWithFda);
    expect(requests).toEqual([
      { method: "GET", pathWithQuery: "/apple-apps", body: null },
      { method: "GET", pathWithQuery: "/apple-apps?refresh=1", body: null }
    ]);
  });

  test("encodes PUT /apple-apps/modes and decodes returned state", async () => {
    const updated: AppleAppsStateWire = {
      ...readyStateWithoutFda,
      modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.read }
    };
    replies.set("PUT /apple-apps/modes", updated);
    requests.length = 0;

    const response = await updateAppleAppModes({
      kind: APPLE_APP_MODES_UPDATE.app,
      app: APPLE_APP.notes,
      mode: APPLE_APP_MODE.read
    });

    expect(response).toEqual(updated);
    expect(requests).toEqual([
      {
        method: "PUT",
        pathWithQuery: "/apple-apps/modes",
        body: JSON.stringify({
          kind: APPLE_APP_MODES_UPDATE.app,
          app: APPLE_APP.notes,
          mode: APPLE_APP_MODE.read
        })
      }
    ]);
  });

  test("rejects malformed Apple apps state payload", async () => {
    replies.set("GET /apple-apps", { modes: "bad", status: {} });
    await expect(getAppleAppsState()).rejects.toThrow("Invalid Apple apps state");
  });
});

describe("appleApps view model", () => {
  const nowMs = Date.parse("2026-12-08T10:02:00.000Z");

  test("offers Off / Read only for Contacts and Off / Read only / Read and act for other apps", () => {
    expect(appleAppModeOptions(APPLE_APP.contacts)).toEqual([
      { value: APPLE_APP_CONTACTS_MODE.off, label: "Off" },
      { value: APPLE_APP_CONTACTS_MODE.read, label: "Read only" }
    ]);
    for (const app of [
      APPLE_APP.calendar,
      APPLE_APP.reminders,
      APPLE_APP.notes,
      APPLE_APP.messages
    ]) {
      expect(appleAppModeOptions(app)).toEqual([
        { value: APPLE_APP_MODE.off, label: "Off" },
        { value: APPLE_APP_MODE.read, label: "Read only" },
        { value: APPLE_APP_MODE.act, label: "Read and act" }
      ]);
    }
    expect(buildAppleAppModeUpdate(APPLE_APP.contacts, APPLE_APP_MODE.act)).toEqual({
      kind: APPLE_APP_MODES_UPDATE.app,
      app: APPLE_APP.contacts,
      mode: APPLE_APP_CONTACTS_MODE.read
    });
  });

  test("stays calm with no FDA callout when Notes and Messages are both Off", () => {
    const view = deriveAppleAppsView({
      state: readyStateWithoutFda,
      nowMs
    });

    expect(view.meta).toBe("3 of 5 on");
    expect(view.fdaBanner).toEqual({ kind: "none" });
    expect(view.rows.find((row) => row.id === APPLE_APP.notes)?.detail).toBeUndefined();
    expect(view.rows.find((row) => row.id === APPLE_APP.messages)?.detail).toBeUndefined();
    expect(view.messagesEvent.visible).toBe(false);
  });

  test("shows FDA warning callout when Notes or Messages is enabled without FDA", () => {
    const notesOnly = deriveAppleAppsView({
      state: {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.read }
      },
      nowMs
    });
    expect(notesOnly.fdaBanner).toEqual({
      kind: "missing",
      title: "Full Disk Access needed",
      message: "Turn on Full Disk Access for Arden in System Settings for fast Notes search."
    });
    expect(notesOnly.rows.find((row) => row.id === APPLE_APP.notes)?.detail).toBe(
      "Needs Full Disk Access"
    );

    const bothOptedIn = deriveAppleAppsView({
      state: {
        ...readyStateWithoutFda,
        modes: {
          ...readyStateWithoutFda.modes,
          notes: APPLE_APP_MODE.act,
          messages: APPLE_APP_MODE.read
        }
      },
      nowMs
    });
    expect(bothOptedIn.fdaBanner).toEqual({
      kind: "missing",
      title: "Full Disk Access needed",
      message:
        "Turn on Full Disk Access for Arden in System Settings for fast Notes search and Messages reading."
    });
    expect(bothOptedIn.rows.find((row) => row.id === APPLE_APP.messages)?.detail).toBe(
      "Needs Full Disk Access"
    );

    const pendingReopen = deriveAppleAppsView({
      state: {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, messages: APPLE_APP_MODE.read }
      },
      fdaPendingReopen: true,
      nowMs
    });
    expect(pendingReopen.fdaBanner).toEqual({
      kind: "reopen",
      title: "Restart Arden to finish",
      message: "macOS applies Full Disk Access after Arden restarts."
    });
    expect(pendingReopen.rows.find((row) => row.id === APPLE_APP.messages)?.detail).toBe(
      "Applies after Arden restarts"
    );
  });

  test("gates Messages New message dependent row on Messages mode and FDA", () => {
    const hiddenWhenOff = deriveAppleAppsView({
      state: {
        ...readyStateWithFda,
        modes: { ...readyStateWithFda.modes, messages: APPLE_APP_MODE.off }
      },
      signalsOverview: makeSignalsOverview(true),
      nowMs
    });
    expect(hiddenWhenOff.messagesEvent).toEqual({
      visible: false,
      fdaState: "granted",
      checked: true,
      disabled: false,
      paused: false,
      tag: "Checked 12 s ago",
      canCheckNow: true
    });

    const disabledWithoutFda = deriveAppleAppsView({
      state: {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, messages: APPLE_APP_MODE.read }
      },
      signalsOverview: makeSignalsOverview(true),
      nowMs
    });
    expect(disabledWithoutFda.messagesEvent).toEqual({
      visible: true,
      fdaState: "missing",
      checked: false,
      disabled: true,
      paused: true,
      tag: "Needs Full Disk Access",
      canCheckNow: false
    });

    const activeWithFda = deriveAppleAppsView({
      state: readyStateWithFda,
      signalsOverview: makeSignalsOverview(true),
      nowMs
    });
    expect(activeWithFda.fdaBanner).toEqual({ kind: "none" });
    expect(activeWithFda.messagesEvent).toEqual({
      visible: true,
      fdaState: "granted",
      checked: true,
      disabled: false,
      paused: false,
      tag: "Checked 12 s ago",
      canCheckNow: true
    });

    const offEventWithFda = deriveAppleAppsView({
      state: readyStateWithFda,
      signalsOverview: makeSignalsOverview(false),
      nowMs
    });
    expect(offEventWithFda.messagesEvent).toEqual({
      visible: true,
      fdaState: "granted",
      checked: false,
      disabled: false,
      paused: true,
      tag: undefined,
      canCheckNow: false
    });
  });

  test("handles platform unavailability and search filtering", () => {
    const nonMacState: AppleAppsStateWire = {
      modes: DEFAULT_APPLE_APP_MODES,
      status: {
        kind: APPLE_APPS_STATUS.unavailable,
        reason: APPLE_APPS_UNAVAILABLE_REASON.nonMacos
      }
    };
    expect(deriveAppleAppsVisibility(nonMacState, "")).toEqual({ kind: "hidden" });
    expect(deriveAppleAppsVisibility(nonMacState, "messages")).toEqual({ kind: "hidden" });

    const helperMissingState: AppleAppsStateWire = {
      modes: DEFAULT_APPLE_APP_MODES,
      status: {
        kind: APPLE_APPS_STATUS.unavailable,
        reason: APPLE_APPS_UNAVAILABLE_REASON.helperMissing
      }
    };
    expect(deriveAppleAppsVisibility(helperMissingState, "")).toEqual({
      kind: "unavailable",
      reason: APPLE_APPS_UNAVAILABLE_REASON.helperMissing,
      matchedCount: 1
    });
    expect(deriveAppleAppsVisibility(helperMissingState, "stripe")).toEqual({ kind: "hidden" });

    expect(filterAppleApps("apple")).toEqual([
      APPLE_APP.calendar,
      APPLE_APP.reminders,
      APPLE_APP.contacts,
      APPLE_APP.notes,
      APPLE_APP.messages
    ]);
    expect(filterAppleApps("calendar")).toEqual([APPLE_APP.calendar]);
    expect(filterAppleApps("reminders")).toEqual([APPLE_APP.reminders]);
    expect(filterAppleApps("contacts")).toEqual([APPLE_APP.contacts]);
    expect(filterAppleApps("notes")).toEqual([APPLE_APP.notes]);
    expect(filterAppleApps("messages")).toEqual([APPLE_APP.messages]);
    expect(filterAppleApps("imessage")).toEqual([APPLE_APP.messages]);
    expect(filterAppleApps("stripe")).toEqual([]);
  });
});
