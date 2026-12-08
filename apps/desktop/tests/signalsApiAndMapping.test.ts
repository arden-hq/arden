import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  AUTOMATION_EVENT_TYPE,
  TRIGGER_STATE,
  TRIGGER_TYPE,
  type Automation
} from "@arden-hq/protocol/automations";
import {
  SIGNAL_CONNECTION_ID,
  SIGNAL_ERROR_KIND,
  SIGNAL_EVENT_SCOPE,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_SOURCE,
  SIGNAL_TIMESTAMP,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import {
  SIGNALS_QUERY_KEY,
  applySignalEventToggle,
  automationsListeningToEvent,
  connectionEventsSummary,
  deriveConnectionEventsView,
  formatLastChecked,
  googleSignalConnectionId,
  presetSignalConnectionId,
  unscheduledPollMessage
} from "@/features/settings/lib/connectionEvents";
import { queryClient } from "@/lib/data/queryClient";

const ORIGINAL_FETCH = globalThis.fetch;

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string | null;
}

const requests: CapturedRequest[] = [];
const replies = new Map<string, unknown>();
let fetchOverride:
  | ((request: CapturedRequest) => Promise<Response> | Response | undefined)
  | undefined;

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

const gmailSource: SignalsOverviewWire["sources"][number] = {
  source: SIGNAL_SOURCE.gmail,
  connection_id: SIGNAL_CONNECTION_ID.gmail,
  label: "Gmail",
  brand: "gmail",
  connected: true,
  active: true,
  status: SIGNAL_HEALTH_STATUS.healthy,
  last_fetched: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:00:00.000Z" },
  next_poll: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:05:00.000Z" },
  consecutive_failures: 0,
  last_error: { kind: SIGNAL_LAST_ERROR.none },
  targets: []
};

const gmailEvent: SignalsOverviewWire["events"][number] = {
  event_type: "email.received",
  connection_id: SIGNAL_CONNECTION_ID.gmail,
  signal_source: SIGNAL_SOURCE.gmail,
  kind: "item",
  label: "New email",
  enabled: true,
  default_enabled: true,
  available: true,
  updated: { kind: SIGNAL_TIMESTAMP.none },
  account_overrides: []
};

const sampleOverview: SignalsOverviewWire = {
  sources: [
    gmailSource,
    {
      source: SIGNAL_SOURCE.calendar,
      connection_id: SIGNAL_CONNECTION_ID.calendar,
      label: "Google Calendar",
      brand: "google-calendar",
      connected: true,
      active: true,
      status: SIGNAL_HEALTH_STATUS.healthy,
      last_fetched: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:01:00.000Z" },
      next_poll: { kind: SIGNAL_TIMESTAMP.none },
      consecutive_failures: 0,
      last_error: { kind: SIGNAL_LAST_ERROR.none },
      targets: []
    },
    {
      source: SIGNAL_SOURCE.github,
      connection_id: SIGNAL_CONNECTION_ID.github,
      label: "GitHub",
      brand: "github",
      connected: true,
      active: true,
      status: SIGNAL_HEALTH_STATUS.degraded,
      last_fetched: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T09:50:00.000Z" },
      next_poll: { kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:20:00.000Z" },
      consecutive_failures: 2,
      last_error: {
        kind: SIGNAL_LAST_ERROR.error,
        error_kind: SIGNAL_ERROR_KIND.rateLimit,
        message: "API rate limit exceeded"
      },
      targets: []
    }
  ],
  events: [
    gmailEvent,
    {
      event_type: "calendar.changed",
      connection_id: SIGNAL_CONNECTION_ID.calendar,
      signal_source: SIGNAL_SOURCE.calendar,
      kind: "item",
      label: "Calendar event added or changed",
      enabled: true,
      default_enabled: true,
      available: true,
      updated: { kind: SIGNAL_TIMESTAMP.none },
      account_overrides: []
    },
    {
      event_type: "event_approaching",
      connection_id: SIGNAL_CONNECTION_ID.calendar,
      signal_source: SIGNAL_SOURCE.calendar,
      kind: "clock",
      label: "Calendar event coming up",
      enabled: true,
      default_enabled: true,
      available: true,
      updated: { kind: SIGNAL_TIMESTAMP.none },
      account_overrides: []
    },
    {
      event_type: "event_ended",
      connection_id: SIGNAL_CONNECTION_ID.calendar,
      signal_source: SIGNAL_SOURCE.calendar,
      kind: "clock",
      label: "Calendar event ended",
      enabled: false,
      default_enabled: true,
      available: true,
      updated: { kind: SIGNAL_TIMESTAMP.none },
      account_overrides: []
    },
    {
      event_type: "github.received",
      connection_id: SIGNAL_CONNECTION_ID.github,
      signal_source: SIGNAL_SOURCE.github,
      kind: "item",
      label: "New GitHub notification",
      enabled: true,
      default_enabled: true,
      available: true,
      updated: { kind: SIGNAL_TIMESTAMP.none },
      account_overrides: []
    }
  ]
};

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
    const captured = { method, path, body };
    requests.push(captured);
    if (fetchOverride !== undefined) {
      const overridden = await fetchOverride(captured);
      if (overridden !== undefined) return overridden;
    }
    return new Response(JSON.stringify(replies.get(`${method} ${path}`) ?? null), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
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

const { getSignalsOverview, setSignalEventEnabled, triggerSignalPoll } =
  await import("@/api/signals");
const { ConnectionEventsSection } =
  await import("@/features/settings/components/ConnectionEventsSection");

describe("signals api client", () => {
  test("decodes GET /signals overview", async () => {
    replies.set("GET /signals", sampleOverview);
    const overview = await getSignalsOverview();
    expect(overview).toEqual(sampleOverview);
  });

  test("encodes PUT /signals/events/:eventType/enabled and decodes update response", async () => {
    const updatedEvent = { ...gmailEvent, enabled: false };
    const updatedSource = {
      ...gmailSource,
      active: false,
      status: SIGNAL_HEALTH_STATUS.paused
    };
    replies.set("PUT /signals/events/email.received/enabled", {
      event: updatedEvent,
      source: updatedSource
    });
    requests.length = 0;

    const response = await setSignalEventEnabled({
      eventType: "email.received",
      enabled: false
    });

    expect(response).toEqual({ event: updatedEvent, source: updatedSource });
    expect(requests).toEqual([
      {
        method: "PUT",
        path: "/signals/events/email.received/enabled",
        body: JSON.stringify({ enabled: false, scope: { kind: SIGNAL_EVENT_SCOPE.all } })
      }
    ]);
  });

  test("triggers POST /signals/sources/:source/poll and decodes response", async () => {
    replies.set("POST /signals/sources/linear/poll", {
      source: SIGNAL_SOURCE.linear,
      scheduled: true
    });
    requests.length = 0;

    const response = await triggerSignalPoll(SIGNAL_SOURCE.linear);
    expect(response).toEqual({ source: SIGNAL_SOURCE.linear, scheduled: true });
    expect(requests).toEqual([
      { method: "POST", path: "/signals/sources/linear/poll", body: null }
    ]);
  });

  test("rejects malformed signals payload", async () => {
    replies.set("GET /signals", { sources: "bad", events: [] });
    await expect(getSignalsOverview()).rejects.toThrow("Invalid signals overview");
  });
});

describe("connectionEvents view model", () => {
  const nowMs = Date.parse("2026-12-08T10:02:00.000Z");

  test("maps google services and mcp presets to their signal connections", () => {
    expect(googleSignalConnectionId("gmail")).toBe(SIGNAL_CONNECTION_ID.gmail);
    expect(googleSignalConnectionId("calendar")).toBe(SIGNAL_CONNECTION_ID.calendar);
    expect(googleSignalConnectionId("google_drive")).toBeUndefined();
    expect(presetSignalConnectionId("github")).toBe(SIGNAL_CONNECTION_ID.github);
    expect(presetSignalConnectionId("gitlab")).toBe(SIGNAL_CONNECTION_ID.gitlab);
    expect(presetSignalConnectionId("linear")).toBe(SIGNAL_CONNECTION_ID.linear);
    expect(presetSignalConnectionId("sentry")).toBe(SIGNAL_CONNECTION_ID.sentry);
    expect(presetSignalConnectionId("vercel")).toBe(SIGNAL_CONNECTION_ID.vercel);
    expect(presetSignalConnectionId("stripe")).toBe(SIGNAL_CONNECTION_ID.stripe);
    expect(presetSignalConnectionId("notion")).toBeUndefined();
  });

  test("formats relative last-checked timestamps with spaces before units", () => {
    expect(formatLastChecked({ kind: SIGNAL_TIMESTAMP.none }, nowMs)).toBe("Not checked yet");
    expect(
      formatLastChecked({ kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:01:55.000Z" }, nowMs)
    ).toBe("Checked just now");
    expect(
      formatLastChecked({ kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:01:48.000Z" }, nowMs)
    ).toBe("Checked 12 s ago");
    expect(
      formatLastChecked({ kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T10:00:00.000Z" }, nowMs)
    ).toBe("Checked 2 min ago");
    expect(
      formatLastChecked({ kind: SIGNAL_TIMESTAMP.at, at: "2026-12-08T07:02:00.000Z" }, nowMs)
    ).toBe("Checked 3 h ago");
    expect(
      formatLastChecked({ kind: SIGNAL_TIMESTAMP.at, at: "2026-12-05T10:02:00.000Z" }, nowMs)
    ).toBe("Checked 3 d ago");
  });

  test("omits footer and banners when all switches are off", () => {
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.gmail,
      connectionTitle: "Gmail",
      overview: sampleOverview,
      pendingToggles: { "email.received": false },
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(view.meta).toBe("Off");
    expect(view.banner).toEqual({ kind: "none" });
    expect(view.foot).toEqual({ kind: "none" });
    expect(view.switchesDisabled).toBe(false);
    expect(view.events).toEqual([
      { eventType: "email.received", label: "New email", enabled: false }
    ]);
  });

  test("shows partial count and checked footer for healthy multi-event connections", () => {
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.calendar,
      connectionTitle: "Google Calendar",
      overview: sampleOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(view.meta).toBe("2 of 3 on");
    expect(view.banner).toEqual({ kind: "none" });
    expect(view.foot).toEqual({ kind: "checked", label: "Checked 1 min ago" });
    expect(view.events).toEqual([
      { eventType: "calendar.changed", label: "Calendar changed", enabled: true },
      { eventType: "event_approaching", label: "Event approaching", enabled: true },
      { eventType: "event_ended", label: "Event ended", enabled: false }
    ]);
  });

  test("shows rate-limit warning banner and suppresses footer when backed off", () => {
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.github,
      connectionTitle: "GitHub",
      overview: sampleOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(view.meta).toBe("On");
    expect(view.switchesDisabled).toBe(false);
    expect(view.foot).toEqual({ kind: "none" });
    expect(view.banner.kind).toBe("rate_limit");
    if (view.banner.kind === "rate_limit") {
      expect(view.banner.title).toBe("Paused by GitHub");
      expect(view.banner.message).toContain("Rate limit reached. Next check at ");
    }
  });

  test("shows transient fetch error banner with retry when non-rate-limit error occurs", () => {
    const erroredOverview: SignalsOverviewWire = {
      ...sampleOverview,
      sources: sampleOverview.sources.map((source) =>
        source.source === SIGNAL_SOURCE.gmail
          ? {
              ...source,
              status: SIGNAL_HEALTH_STATUS.degraded,
              consecutive_failures: 1,
              last_error: {
                kind: SIGNAL_LAST_ERROR.error,
                error_kind: SIGNAL_ERROR_KIND.network,
                message: "Network timeout"
              }
            }
          : source
      )
    };
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.gmail,
      connectionTitle: "Gmail",
      overview: erroredOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(view.banner).toEqual({
      kind: "error",
      title: "Couldn’t check for events",
      message: "Network timeout",
      retryable: true
    });
    expect(view.foot).toEqual({ kind: "none" });
  });

  test("shows permission required banner with retry and hides retry on unavailable error", () => {
    const permissionOverview: SignalsOverviewWire = {
      ...sampleOverview,
      sources: sampleOverview.sources.map((source) =>
        source.source === SIGNAL_SOURCE.github
          ? {
              ...source,
              status: SIGNAL_HEALTH_STATUS.permissionRequired,
              consecutive_failures: 1,
              last_error: {
                kind: SIGNAL_LAST_ERROR.error,
                error_kind: SIGNAL_ERROR_KIND.permission,
                message: "GitHub connection doesn’t include Issues and Pull requests read permission."
              }
            }
          : source
      )
    };
    const permissionView = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.github,
      connectionTitle: "GitHub",
      overview: permissionOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(permissionView.banner).toEqual({
      kind: "error",
      title: "Permission required",
      message: "GitHub connection doesn’t include Issues and Pull requests read permission.",
      retryable: true
    });
    expect(permissionView.foot).toEqual({ kind: "none" });

    const unavailableOverview: SignalsOverviewWire = {
      ...sampleOverview,
      sources: sampleOverview.sources.map((source) =>
        source.source === SIGNAL_SOURCE.github
          ? {
              ...source,
              status: SIGNAL_HEALTH_STATUS.degraded,
              consecutive_failures: 1,
              last_error: {
                kind: SIGNAL_LAST_ERROR.error,
                error_kind: SIGNAL_ERROR_KIND.unavailable,
                message: "Events are unavailable for this connection."
              }
            }
          : source
      )
    };
    const unavailableView = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.github,
      connectionTitle: "GitHub",
      overview: unavailableOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(unavailableView.banner).toEqual({
      kind: "error",
      title: "Couldn’t check for events",
      message: "Events are unavailable for this connection.",
      retryable: false
    });
    expect(unavailableView.foot).toEqual({ kind: "none" });
  });

  test("disables switches and shows reconnect note when auth lapsed", () => {
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.gmail,
      connectionTitle: "Gmail",
      overview: sampleOverview,
      pendingToggles: {},
      authLapsed: true,
      connectionDisabled: false,
      actionError: null,
      nowMs
    });
    expect(view.meta).toBe("On");
    expect(view.switchesDisabled).toBe(true);
    expect(view.banner).toEqual({ kind: "none" });
    expect(view.foot).toEqual({ kind: "note", text: "Paused until you reconnect." });
  });

  test("shows Off meta and paused note when connection is disabled", () => {
    const view = deriveConnectionEventsView({
      connectionId: SIGNAL_CONNECTION_ID.github,
      connectionTitle: "GitHub",
      overview: sampleOverview,
      pendingToggles: {},
      authLapsed: false,
      connectionDisabled: true,
      actionError: null,
      nowMs
    });
    expect(view.meta).toBe("Off");
    expect(view.switchesDisabled).toBe(true);
    expect(view.banner).toEqual({ kind: "none" });
    expect(view.foot).toEqual({ kind: "note", text: "Paused while GitHub is off." });
  });

  test("summarizes switched-on events for the Connections overview", () => {
    expect(connectionEventsSummary(sampleOverview, SIGNAL_CONNECTION_ID.calendar)).toBe(
      "2 events on"
    );
    expect(connectionEventsSummary(sampleOverview, SIGNAL_CONNECTION_ID.github)).toBe(
      "New notification on"
    );
    expect(connectionEventsSummary(sampleOverview, SIGNAL_CONNECTION_ID.linear)).toBeUndefined();
    expect(connectionEventsSummary(undefined, SIGNAL_CONNECTION_ID.gmail)).toBeUndefined();

    const expandedOverview: SignalsOverviewWire = {
      sources: sampleOverview.sources,
      events: [
        ...sampleOverview.events,
        {
          event_type: "gitlab.received",
          connection_id: SIGNAL_CONNECTION_ID.gitlab,
          signal_source: SIGNAL_SOURCE.gitlab,
          kind: "item",
          label: "New GitLab to-do",
          enabled: true,
          default_enabled: true,
          available: true,
          updated: { kind: SIGNAL_TIMESTAMP.none },
          account_overrides: []
        },
        {
          event_type: "sentry.received",
          connection_id: SIGNAL_CONNECTION_ID.sentry,
          signal_source: SIGNAL_SOURCE.sentry,
          kind: "item",
          label: "New Sentry issue",
          enabled: true,
          default_enabled: true,
          available: true,
          updated: { kind: SIGNAL_TIMESTAMP.none },
          account_overrides: []
        },
        {
          event_type: "vercel.received",
          connection_id: SIGNAL_CONNECTION_ID.vercel,
          signal_source: SIGNAL_SOURCE.vercel,
          kind: "item",
          label: "Vercel deployment status",
          enabled: true,
          default_enabled: true,
          available: true,
          updated: { kind: SIGNAL_TIMESTAMP.none },
          account_overrides: []
        },
        {
          event_type: "stripe.received",
          connection_id: SIGNAL_CONNECTION_ID.stripe,
          signal_source: SIGNAL_SOURCE.stripe,
          kind: "item",
          label: "New Stripe event",
          enabled: true,
          default_enabled: true,
          available: true,
          updated: { kind: SIGNAL_TIMESTAMP.none },
          account_overrides: []
        }
      ]
    };
    expect(connectionEventsSummary(expandedOverview, SIGNAL_CONNECTION_ID.gitlab)).toBe(
      "New to-do on"
    );
    expect(connectionEventsSummary(expandedOverview, SIGNAL_CONNECTION_ID.sentry)).toBe(
      "New issue on"
    );
    expect(connectionEventsSummary(expandedOverview, SIGNAL_CONNECTION_ID.vercel)).toBe(
      "New deployment on"
    );
    expect(connectionEventsSummary(expandedOverview, SIGNAL_CONNECTION_ID.stripe)).toBe(
      "New event on"
    );
  });

  test("applies event toggle responses to cached overview", () => {
    const nextEvent = { ...gmailEvent, enabled: false };
    const nextSource = {
      ...gmailSource,
      active: false,
      status: SIGNAL_HEALTH_STATUS.paused
    };
    const patched = applySignalEventToggle(sampleOverview, {
      event: nextEvent,
      source: nextSource
    });
    expect(patched.events[0]?.enabled).toBe(false);
    expect(patched.sources[0]?.status).toBe(SIGNAL_HEALTH_STATUS.paused);
    expect(patched.events[1]?.enabled).toBe(true);
  });

  test("finds automations listening to a specific connection event", () => {
    const sampleAutomations: ReadonlyArray<Pick<Automation, "task_id" | "name" | "triggers">> = [
      {
        task_id: "auto-1",
        name: "Morning triage",
        triggers: [
          {
            id: "t1",
            type: TRIGGER_TYPE.event,
            event_type: AUTOMATION_EVENT_TYPE.email_received,
            run_only_if: { kind: TRIGGER_STATE.any_event },
            condition: { kind: TRIGGER_STATE.none }
          }
        ]
      }
    ];
    expect(
      automationsListeningToEvent(sampleAutomations, "email.received").map((a) => a.task_id)
    ).toEqual(["auto-1"]);
    expect(automationsListeningToEvent(sampleAutomations, "github.received")).toEqual([]);
  });

  test("describes unscheduled poll cooldown, error, and inactive states honestly", () => {
    expect(unscheduledPollMessage(undefined, nowMs)).toBe(
      "Couldn’t check right now. Try again shortly."
    );
    expect(unscheduledPollMessage(gmailSource, nowMs)).toContain(
      "Waiting for cooldown. Next check at "
    );
    expect(
      unscheduledPollMessage(
        {
          ...gmailSource,
          next_poll: { kind: SIGNAL_TIMESTAMP.none },
          connected: false
        },
        nowMs
      )
    ).toBe("Connection isn’t active. Reconnect and try again.");
    expect(
      unscheduledPollMessage(
        {
          ...gmailSource,
          next_poll: { kind: SIGNAL_TIMESTAMP.none },
          active: false
        },
        nowMs
      )
    ).toBe("Event watching is paused.");
    expect(unscheduledPollMessage(sampleOverview.sources[2], nowMs)).toContain(
      "Rate limit reached. Next check at "
    );
  });
});

describe("ConnectionEventsSection Check now", () => {
  test("displays cooldown status when triggerSignalPoll returns scheduled=false", async () => {
    const futureNextPoll = new Date(Date.now() + 10 * 60_000).toISOString();
    const cooldownOverview: SignalsOverviewWire = {
      ...sampleOverview,
      sources: sampleOverview.sources.map((source) =>
        source.source === SIGNAL_SOURCE.gmail
          ? { ...source, next_poll: { kind: SIGNAL_TIMESTAMP.at, at: futureNextPoll } }
          : source
      )
    };

    queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, cooldownOverview);

    fetchOverride = (req) => {
      if (req.method === "POST" && req.path === "/signals/sources/gmail/poll") {
        return new Response(
          JSON.stringify({ source: SIGNAL_SOURCE.gmail, scheduled: false }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (req.method === "GET" && req.path === "/signals") {
        return new Response(JSON.stringify(cooldownOverview), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      return undefined;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(ConnectionEventsSection, {
            connectionId: SIGNAL_CONNECTION_ID.gmail,
            connectionTitle: "Gmail"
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

      expect(host.textContent).toContain("Couldn’t check for events");
      expect(host.textContent).toContain("Waiting for cooldown. Next check at ");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("surfaces refetch errors when GET /signals fails after Check now", async () => {
    queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, sampleOverview);

    fetchOverride = (req) => {
      if (req.method === "POST" && req.path === "/signals/sources/gmail/poll") {
        return new Response(
          JSON.stringify({ source: SIGNAL_SOURCE.gmail, scheduled: true }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (req.method === "GET" && req.path === "/signals") {
        return new Response(JSON.stringify({ detail: "Signals service unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" }
        });
      }
      return undefined;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(ConnectionEventsSection, {
            connectionId: SIGNAL_CONNECTION_ID.gmail,
            connectionTitle: "Gmail"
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

      expect(host.textContent).toContain("Couldn’t check for events");
      expect(host.textContent).toContain("Signals service unavailable");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
