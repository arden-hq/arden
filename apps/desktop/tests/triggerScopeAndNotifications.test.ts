import { describe, expect, test } from "bun:test";
import {
  AUTOMATION_EVENT_TYPE,
  PROACTIVE_EVENTS,
  SYSTEM_TRIGGER_SCOPE,
  type AutomationEventType
} from "@arden-hq/protocol/automations";
import {
  NOTICE_RECORD,
  NOTICE_TIER,
  NOTIFICATION_LEVEL,
  noticeTier,
  notifyOwner
} from "@arden-hq/protocol/notifications";
import { triggerChoicesForScope, triggerMenuGroups } from "@/domain/automation/triggerMenuGroups";

const ALL_EVENTS: readonly AutomationEventType[] = Object.values(AUTOMATION_EVENT_TYPE);

describe("triggerChoicesForScope", () => {
  test("item_events scope restricts Events trigger picker to proactive signal and calendar events", () => {
    const scoped = triggerChoicesForScope(ALL_EVENTS, SYSTEM_TRIGGER_SCOPE.item_events);
    expect(scoped).toEqual({
      includeTimeAndActivity: false,
      offered: [
        AUTOMATION_EVENT_TYPE.event_approaching,
        AUTOMATION_EVENT_TYPE.calendar_changed,
        AUTOMATION_EVENT_TYPE.email_received,
        AUTOMATION_EVENT_TYPE.github_received,
        AUTOMATION_EVENT_TYPE.gitlab_received,
        AUTOMATION_EVENT_TYPE.linear_received,
        AUTOMATION_EVENT_TYPE.sentry_received,
        AUTOMATION_EVENT_TYPE.vercel_received,
        AUTOMATION_EVENT_TYPE.stripe_received,
        AUTOMATION_EVENT_TYPE.imessage_received
      ],
      internal: [],
      includeMcpEvents: false
    });
    expect(triggerChoicesForScope([], SYSTEM_TRIGGER_SCOPE.item_events)).toEqual({
      includeTimeAndActivity: false,
      offered: [...PROACTIVE_EVENTS],
      internal: [],
      includeMcpEvents: false
    });
  });

  test("triggerMenuGroups places all inbound item notifications together", () => {
    const grouped = triggerMenuGroups([
      AUTOMATION_EVENT_TYPE.email_received,
      AUTOMATION_EVENT_TYPE.github_received,
      AUTOMATION_EVENT_TYPE.gitlab_received,
      AUTOMATION_EVENT_TYPE.linear_received,
      AUTOMATION_EVENT_TYPE.sentry_received,
      AUTOMATION_EVENT_TYPE.vercel_received,
      AUTOMATION_EVENT_TYPE.stripe_received,
      AUTOMATION_EVENT_TYPE.imessage_received
    ]);
    expect(grouped).toEqual({
      groups: [
        {
          id: "inbox",
          label: "Messages and notifications",
          events: [
            AUTOMATION_EVENT_TYPE.email_received,
            AUTOMATION_EVENT_TYPE.github_received,
            AUTOMATION_EVENT_TYPE.gitlab_received,
            AUTOMATION_EVENT_TYPE.linear_received,
            AUTOMATION_EVENT_TYPE.sentry_received,
            AUTOMATION_EVENT_TYPE.vercel_received,
            AUTOMATION_EVENT_TYPE.stripe_received,
            AUTOMATION_EVENT_TYPE.imessage_received
          ]
        }
      ],
      flat: []
    });
  });

  test("any scope offers time, activity, user events, mcp events, and internals", () => {
    const open = triggerChoicesForScope(ALL_EVENTS, SYSTEM_TRIGGER_SCOPE.any);
    expect(open.includeTimeAndActivity).toBe(true);
    expect(open.includeMcpEvents).toBe(true);
    expect(open.offered).toContain(AUTOMATION_EVENT_TYPE.event_approaching);
    expect(open.offered).toContain(AUTOMATION_EVENT_TYPE.chat_quiet);
    expect(open.internal.length).toBeGreaterThan(0);
  });
});

describe("posted notification tier", () => {
  const posted = {
    kind: NOTICE_RECORD.entity,
    key: "post:1",
    status: "posted",
    shown: true,
    unread: true
  } as const;

  test("filtered Events posts notify under the default Questions, approvals & events setting", () => {
    expect(noticeTier(posted)).toBe(NOTICE_TIER.needs_you);
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.needs_you, inFront: false })
    ).toBe(true);
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.everything, inFront: false })
    ).toBe(true);
  });

  test("Events posts stay silent when notifications are off, Arden is in front, or the record is hidden", () => {
    expect(notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.off, inFront: false })).toBe(
      false
    );
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.needs_you, inFront: true })
    ).toBe(false);
    expect(
      notifyOwner({
        record: { ...posted, shown: false },
        level: NOTIFICATION_LEVEL.needs_you,
        inFront: false
      })
    ).toBe(false);
  });
});
