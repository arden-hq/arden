import { describe, expect, test } from "bun:test";
import {
  AUTOMATION_EVENT_TYPE,
  ITEM_EVENTS,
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
import { triggerChoicesForScope } from "@/domain/automation/triggerMenuGroups";

const ALL_EVENTS: readonly AutomationEventType[] = Object.values(AUTOMATION_EVENT_TYPE);

describe("triggerChoicesForScope", () => {
  test("item_events scope restricts Events trigger picker to email, github, and calendar items", () => {
    const scoped = triggerChoicesForScope(ALL_EVENTS, SYSTEM_TRIGGER_SCOPE.item_events);
    expect(scoped).toEqual({
      includeTimeAndActivity: false,
      offered: [
        AUTOMATION_EVENT_TYPE.calendar_changed,
        AUTOMATION_EVENT_TYPE.email_received,
        AUTOMATION_EVENT_TYPE.github_received
      ],
      internal: [],
      includeMcpEvents: false
    });
    expect(triggerChoicesForScope([], SYSTEM_TRIGGER_SCOPE.item_events)).toEqual({
      includeTimeAndActivity: false,
      offered: [...ITEM_EVENTS],
      internal: [],
      includeMcpEvents: false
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

  test("routine Events posts do not fire OS popups in Questions & approvals mode", () => {
    expect(noticeTier(posted)).toBe(NOTICE_TIER.everything);
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.needs_you, inFront: false })
    ).toBe(false);
    expect(notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.off, inFront: false })).toBe(
      false
    );
  });

  test("unread Events posts still notify in Everything mode when Arden is not in front", () => {
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.everything, inFront: false })
    ).toBe(true);
    expect(
      notifyOwner({ record: posted, level: NOTIFICATION_LEVEL.everything, inFront: true })
    ).toBe(false);
    expect(
      notifyOwner({
        record: { ...posted, unread: false },
        level: NOTIFICATION_LEVEL.everything,
        inFront: false
      })
    ).toBe(false);
  });
});
