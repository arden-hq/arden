import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { chatRoutes } from "@arden-hq/protocol/chat";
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
  type AppleApp,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import {
  CONNECTION_EVENT_TYPE,
  SIGNAL_CONNECTION_ID,
  SIGNAL_ERROR_KIND,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_SOURCE,
  SIGNAL_TIMESTAMP,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { buildAppleAppModeUpdate, mergeAppleAppModeState } from "@/api/appleApps";
import {
  APPLE_APPS_QUERY_KEY,
  appleAppModeOptions,
  deriveAppleAppsView,
  deriveAppleAppsVisibility,
  filterAppleApps
} from "@/features/settings/lib/appleApps";
import { SIGNALS_QUERY_KEY } from "@/features/settings/lib/connectionEvents";
import { queryClient } from "@/lib/data/queryClient";

const ORIGINAL_FETCH = globalThis.fetch;

interface CapturedRequest {
  readonly method: string;
  readonly pathWithQuery: string;
  readonly body: string | null;
}

const requests: CapturedRequest[] = [];
const replies = new Map<string, unknown>();
let fetchOverride:
  | ((request: CapturedRequest) => Promise<Response> | Response | undefined)
  | undefined;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function findSegmentedTab(container: HTMLElement, groupLabel: string, tabLabel: string): HTMLElement {
  const group = container.querySelector<HTMLElement>(`[aria-label="${groupLabel}"]`);
  if (!group) throw new Error(`Missing segmented control: ${groupLabel}`);
  const tabs = Array.from(group.querySelectorAll<HTMLElement>("[role='tab']"));
  const match = tabs.find((tab) => tab.textContent?.trim() === tabLabel);
  if (!match) throw new Error(`Missing tab ${tabLabel} in ${groupLabel}`);
  return match;
}

function selectedSegmentedLabel(container: HTMLElement, groupLabel: string): string | undefined {
  const group = container.querySelector<HTMLElement>(`[aria-label="${groupLabel}"]`);
  if (!group) return undefined;
  const selected = group.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
  return selected?.textContent?.trim();
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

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
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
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
    const captured = { method, pathWithQuery, body };
    requests.push(captured);
    if (fetchOverride !== undefined) {
      const overridden = await fetchOverride(captured);
      if (overridden !== undefined) return overridden;
    }
    const reply = replies.get(`${method} ${pathWithQuery}`) ?? replies.get(`${method} ${path}`);
    return jsonResponse(reply ?? null);
  });
});

beforeEach(() => {
  fetchOverride = undefined;
  requests.length = 0;
  queryClient.clear();
});

afterAll(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  Reflect.deleteProperty(window, "ardenDesktop");
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  await GlobalRegistrator.unregister();
});

const { getAppleAppsState, updateAppleAppModes } = await import("@/api/appleApps");
const { AppleAppsSection } = await import("@/features/settings/components/AppleAppsSection");
const { ConnectionsTab } = await import("@/features/settings/components/ConnectionsTab");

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
      message: "Turn on Full Disk Access for Arden to read Notes."
    });
    expect(notesOnly.rows.find((row) => row.id === APPLE_APP.notes)?.detail).toBeUndefined();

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
      message: "Turn on Full Disk Access for Arden to read Notes and Messages."
    });
    expect(bothOptedIn.rows.find((row) => row.id === APPLE_APP.messages)?.detail).toBeUndefined();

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
    expect(pendingReopen.rows.find((row) => row.id === APPLE_APP.messages)?.detail).toBeUndefined();
    expect(pendingReopen.messagesEvent.tag).toBeUndefined();
    expect(pendingReopen.messagesEvent.disabled).toBe(true);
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
      tag: undefined,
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

  test("mergeAppleAppModeState preserves other apps modes while applying the target app", () => {
    const current: AppleAppsStateWire = {
      ...readyStateWithFda,
      modes: {
        ...readyStateWithFda.modes,
        notes: APPLE_APP_MODE.off,
        messages: APPLE_APP_MODE.act
      }
    };
    const staleOtherAppResponse: AppleAppsStateWire = {
      ...readyStateWithFda,
      modes: {
        ...readyStateWithFda.modes,
        notes: APPLE_APP_MODE.read,
        messages: APPLE_APP_MODE.off
      }
    };
    const merged = mergeAppleAppModeState(current, APPLE_APP.notes, staleOtherAppResponse);
    expect(merged.modes).toEqual({
      ...current.modes,
      notes: APPLE_APP_MODE.read,
      messages: APPLE_APP_MODE.act
    });
  });
});

describe("AppleAppsSection race guards and Check now", () => {
  test("out-of-order fast clicks on an Apple app keep the latest mode", async () => {
    const firstPut = createDeferred<Response>();
    const secondPut = createDeferred<Response>();
    let putCount = 0;

    fetchOverride = (req) => {
      if (req.method === "PUT" && req.pathWithQuery === "/apple-apps/modes") {
        putCount += 1;
        return putCount === 1 ? firstPut.promise : secondPut.promise;
      }
      if (req.method === "GET" && req.pathWithQuery === "/signals") {
        return jsonResponse(makeSignalsOverview(false));
      }
      return undefined;
    };

    function Host() {
      const [state, setState] = useState<AppleAppsStateWire>(readyStateWithoutFda);
      return createElement(AppleAppsSection, {
        state,
        needle: "",
        onStateChange: (next: AppleAppsStateWire, app: AppleApp) =>
          setState((current) => mergeAppleAppModeState(current, app, next)),
        onRefresh: async () => undefined
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(Host));
        await flushMicrotasks();
      });

      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Off");

      await act(async () => {
        findSegmentedTab(host, "Notes access", "Read only").click();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read only");

      await act(async () => {
        findSegmentedTab(host, "Notes access", "Read and act").click();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");

      const secondState: AppleAppsStateWire = {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.act }
      };
      const firstState: AppleAppsStateWire = {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.read }
      };

      await act(async () => {
        secondPut.resolve(jsonResponse(secondState));
        await flushMicrotasks();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");

      await act(async () => {
        firstPut.resolve(jsonResponse(firstState));
        await flushMicrotasks();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("earlier mode response settling first does not clear newer pending mode", async () => {
    const firstPut = createDeferred<Response>();
    const secondPut = createDeferred<Response>();
    let putCount = 0;

    fetchOverride = (req) => {
      if (req.method === "PUT" && req.pathWithQuery === "/apple-apps/modes") {
        putCount += 1;
        return putCount === 1 ? firstPut.promise : secondPut.promise;
      }
      if (req.method === "GET" && req.pathWithQuery === "/signals") {
        return jsonResponse(makeSignalsOverview(false));
      }
      return undefined;
    };

    function Host() {
      const [state, setState] = useState<AppleAppsStateWire>(readyStateWithoutFda);
      return createElement(AppleAppsSection, {
        state,
        needle: "",
        onStateChange: (next: AppleAppsStateWire, app: AppleApp) =>
          setState((current) => mergeAppleAppModeState(current, app, next)),
        onRefresh: async () => undefined
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(Host));
        await flushMicrotasks();
      });

      await act(async () => {
        findSegmentedTab(host, "Notes access", "Read only").click();
        findSegmentedTab(host, "Notes access", "Read and act").click();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");

      const firstState: AppleAppsStateWire = {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.read }
      };
      const secondState: AppleAppsStateWire = {
        ...readyStateWithoutFda,
        modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.act }
      };

      await act(async () => {
        firstPut.resolve(jsonResponse(firstState));
        await flushMicrotasks();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");

      await act(async () => {
        secondPut.resolve(jsonResponse(secondState));
        await flushMicrotasks();
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read and act");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("delayed GET /apple-apps?refresh=1 does not overwrite a newer PUT /apple-apps/modes", async () => {
    const delayedRefresh = createDeferred<Response>();
    const updatedNotesState: AppleAppsStateWire = {
      ...readyStateWithoutFda,
      modes: { ...readyStateWithoutFda.modes, notes: APPLE_APP_MODE.read }
    };

    replies.set("GET /google/accounts", { accounts: [], oauth_configured: false, pending_oauth: [] });
    replies.set("GET /mcp/presets", { presets: [] });
    replies.set("GET /mcp/servers", { servers: [] });
    replies.set("GET /mcp/github", { connection: { kind: "disconnected" } });
    replies.set(`POST ${chatRoutes.connectionResume}`, { resumed: [] });
    replies.set("GET /signals", makeSignalsOverview(false));
    replies.set("GET /apple-apps", readyStateWithoutFda);
    replies.set("PUT /apple-apps/modes", updatedNotesState);

    let refreshRequested = false;
    fetchOverride = (req) => {
      if (req.method === "GET" && req.pathWithQuery === "/apple-apps?refresh=1") {
        refreshRequested = true;
        return delayedRefresh.promise;
      }
      return undefined;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(ConnectionsTab));
      });
      await act(async () => {
        await flushMicrotasks(12);
      });

      expect(queryClient.getQueryState(["connections"])?.status).toBe("success");
      expect(queryClient.getQueryState(APPLE_APPS_QUERY_KEY)?.status).toBe("success");
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Off");

      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await flushMicrotasks();
      });
      expect(refreshRequested).toBe(true);

      await act(async () => {
        findSegmentedTab(host, "Notes access", "Read only").click();
        await flushMicrotasks(8);
      });
      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read only");

      await act(async () => {
        delayedRefresh.resolve(jsonResponse(readyStateWithoutFda));
        await flushMicrotasks(8);
      });

      expect(selectedSegmentedLabel(host, "Notes access")).toBe("Read only");
      expect(queryClient.getQueryData<AppleAppsStateWire>(APPLE_APPS_QUERY_KEY)?.modes.notes).toBe(
        APPLE_APP_MODE.read
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("Check now awaits poll and refetch and shows cooldown status when unscheduled", async () => {
    const futureNextPoll = new Date(Date.now() + 5 * 60_000).toISOString();
    const baseOverview = makeSignalsOverview(true);
    const cooldownOverview: SignalsOverviewWire = {
      ...baseOverview,
      sources: baseOverview.sources.map((source) => ({
        ...source,
        next_poll: { kind: SIGNAL_TIMESTAMP.at, at: futureNextPoll },
        last_error: { kind: SIGNAL_LAST_ERROR.none }
      }))
    };
    const pollDeferred = createDeferred<Response>();

    queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, makeSignalsOverview(true));

    fetchOverride = (req) => {
      if (req.method === "POST" && req.pathWithQuery === "/signals/sources/imessage/poll") {
        return pollDeferred.promise;
      }
      if (req.method === "GET" && req.pathWithQuery === "/signals") {
        return jsonResponse(cooldownOverview);
      }
      return undefined;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(AppleAppsSection, {
            state: readyStateWithFda,
            needle: "",
            onStateChange: () => undefined,
            onRefresh: async () => undefined
          })
        );
        await flushMicrotasks();
      });

      const checkButton = Array.from(host.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Check now"
      );
      if (!checkButton) throw new Error("Missing Check now button");

      await act(async () => {
        checkButton.click();
        await flushMicrotasks();
      });
      expect(host.textContent).toContain("Checking");

      await act(async () => {
        pollDeferred.resolve(jsonResponse({ source: SIGNAL_SOURCE.imessage, scheduled: false }));
        await flushMicrotasks(8);
      });

      expect(host.textContent).toContain("Waiting for cooldown. Next check at ");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("Check now surfaces iMessage source errors after refetch", async () => {
    const baseOverview = makeSignalsOverview(true);
    const failedOverview: SignalsOverviewWire = {
      ...baseOverview,
      sources: baseOverview.sources.map((source) => ({
        ...source,
        status: SIGNAL_HEALTH_STATUS.degraded,
        consecutive_failures: 1,
        last_error: {
          kind: SIGNAL_LAST_ERROR.error,
          error_kind: SIGNAL_ERROR_KIND.unavailable,
          message: "Messages database is locked."
        }
      }))
    };

    queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, makeSignalsOverview(true));

    fetchOverride = (req) => {
      if (req.method === "POST" && req.pathWithQuery === "/signals/sources/imessage/poll") {
        return jsonResponse({ source: SIGNAL_SOURCE.imessage, scheduled: true });
      }
      if (req.method === "GET" && req.pathWithQuery === "/signals") {
        return jsonResponse(failedOverview);
      }
      return undefined;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(AppleAppsSection, {
            state: readyStateWithFda,
            needle: "",
            onStateChange: () => undefined,
            onRefresh: async () => undefined
          })
        );
        await flushMicrotasks();
      });

      const checkButton = Array.from(host.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Check now"
      );
      if (!checkButton) throw new Error("Missing Check now button");

      await act(async () => {
        checkButton.click();
        await flushMicrotasks(8);
      });

      expect(host.textContent).toContain("Couldn’t check for messages");
      expect(host.textContent).toContain("Messages database is locked.");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
