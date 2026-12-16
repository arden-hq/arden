import { expect, test } from "bun:test";
import type { PermissionRuleItem, ScopedPermissionRules } from "@arden-hq/protocol/permissions";
import {
  inheritedRuleGroup,
  ruleState,
  scopedRuleSummary,
  settingsRules
} from "../src/components/domain/rules/ruleGroups";

const grant: PermissionRuleItem = {
  id: "grant",
  list: { kind: "automation", automation_id: "briefing" },
  decision: "allow",
  from: { kind: "standalone" },
  subject: { kind: "tool", tool: "email_send", title: "Send email", owner: { kind: "arden" } }
};

const send: PermissionRuleItem = {
  id: "send",
  list: { kind: "global" },
  decision: "ask",
  from: { kind: "standalone" },
  subject: { kind: "tool", tool: "email_send", title: "Send email", owner: { kind: "arden" } }
};

const scope: ScopedPermissionRules = {
  rules: [grant],
  inherited: [send],
  stricter: [{ rule_id: grant.id, by: send.id }],
  read_only: { blocked: [grant.id, send.id], limited: [] },
  requires_approval: []
};

test("an automation shows the stronger rule without changing the saved grant", () => {
  for (const mode of ["safe", "ask", "allow"] as const) {
    const row = scopedRuleSummary({ rule: grant, scope, mode });
    expect(row.status).toBe("Asks first");
    expect(row.detail).toContain("global rule");
  }
  expect(grant.decision).toBe("allow");
});

test("Read only overrides Ask, while a read action remains available", () => {
  const read: PermissionRuleItem = {
    ...grant, id: "read", subject: { kind: "tool", tool: "email_search", title: "Search", owner: { kind: "arden" } }
  };
  const current = { ...scope, rules: [grant, read] };
  const row = (rule: PermissionRuleItem) => scopedRuleSummary({ rule, scope: current, mode: "read_only" });
  expect(row(grant).status).toBe("Blocked");
  expect(row(grant).detail).toContain("Read only");
  expect(row(send).detail).toContain("global rule is set to Ask");
  expect(row(read).status).toBe("Allowed");
});

test("an unknown mode or missing rule never promises automatic sending", () => {
  expect(scopedRuleSummary({ rule: grant, scope, mode: undefined }).status).toBe("Check mode");
  const missing = { ...scope, inherited: [] };
  expect(scopedRuleSummary({ rule: grant, scope: missing, mode: "allow" }).status).toBe("Check rules");
});

test("mail tools use the same Allow rule as other actions", () => {
  const list = { kind: "system" } as const;
  for (const tool of ["email_send", "email_reply", "email_forward", "email_draft"]) {
    const rule: PermissionRuleItem = {
      ...send,
      list,
      decision: "allow",
      subject: { kind: "tool", tool, title: "Mail", owner: { kind: "arden" } }
    };
    expect(ruleState(rule, [rule])).toBe("Allow");
    expect(rule.decision).toBe("allow");
  }
});

test("a stronger Space rule is visible", () => {
  const space: PermissionRuleItem = { ...send, list: { kind: "space", space_id: "home" } };
  const current = { ...scope, inherited: [space] };
  const row = scopedRuleSummary({ rule: grant, scope: current, mode: "safe" });
  expect(row.detail).toContain("Space rule");
  expect(scopedRuleSummary({ rule: space, scope: current, mode: "safe", spaceNames: { home: "Home" } }).detail).toBe("The rule in Home");
});

test("Read only limits commands to reads even when their tool rule allows more", () => {
  const rule: PermissionRuleItem = {
    ...grant, id: "shell", subject: { kind: "tool", tool: "exec_command", title: "Command", owner: { kind: "arden" } }
  };
  const view = { rule, scope: { ...scope, rules: [rule], read_only: { blocked: [], limited: [rule.id] } } };
  expect(scopedRuleSummary({ ...view, mode: "read_only" }).status).toBe("Reads only");
  expect(scopedRuleSummary({ ...view, mode: "ask" }).status).toBe("Allowed");
  expect(scopedRuleSummary({ ...view, mode: undefined }).status).toBe("Check mode");
});

test("required approvals take precedence over an automation’s saved Allow", () => {
  const rule: PermissionRuleItem = {
    ...grant,
    id: "change", subject: { kind: "tool", tool: "automation_update", title: "Edit automation", owner: { kind: "arden" } }
  };
  const current = { ...scope, rules: [rule], requires_approval: [rule.id] };
  const row = scopedRuleSummary({ rule, scope: current, mode: "allow" });
  expect(row.status).toBe("Asks first");
  expect(row.detail).toBe("Always requires approval");
});

test("advisory words stay out of enforced groups and each compiled decision is visible", () => {
  const soft: PermissionRuleItem = {
    ...send, id: "soft", decision: "never", subject: { kind: "words", text: "sharing surprises" }
  };
  const hard: PermissionRuleItem = {
    ...soft, id: "hard", subject: { kind: "words", text: "Ask about receipts and block invoices" }
  };
  const child: PermissionRuleItem = { ...send, id: "receipts", from: { kind: "words", rule_id: hard.id } };
  const other: PermissionRuleItem = { ...child, id: "invoices", decision: "never", subject: { kind: "path", path: "/Invoices", access: "read" } };
  const rules = [soft, hard, child, other, send];
  expect(settingsRules(rules, "guidance")).toEqual([soft]);
  expect(settingsRules(rules, "never")).toEqual([]);
  expect(settingsRules(rules, "ask")).toEqual([send]);
  expect(settingsRules(rules, "words")).toEqual([hard, child, other]);
  expect(ruleState(soft, rules)).toBe("Suggests blocking");
  expect(ruleState(child, rules)).toBe("Ask");
  expect(ruleState(other, rules)).toBe("Deny");
  const view = { rule: soft, scope: { ...scope, inherited: rules } };
  expect(scopedRuleSummary({ ...view, mode: "safe" }).status).toBe("Auto guidance");
  expect(scopedRuleSummary({ ...view, mode: "allow" }).status).toBe("Auto guidance off");
});

test("Space guidance shows the preference once and never claims to enforce it", () => {
  for (const [decision, status] of [
    ["allow", "Suggests allowing"],
    ["ask", "Suggests asking"],
    ["never", "Suggests blocking"]
  ] as const) {
    const rule: PermissionRuleItem = {
      ...send,
      list: { kind: "space", space_id: "home" },
      decision,
      subject: { kind: "words", text: "Sharing preferences" }
    };
    const current = { ...scope, rules: [rule], inherited: [], stricter: [] };
    const view = (mode: "safe" | "allow" | "ask" | "read_only" | undefined) =>
      scopedRuleSummary({ rule, scope: current, mode });
    const hint = `${status} in Auto only`;
    expect(view("safe")).toEqual({ status: "Auto guidance", detail: undefined, hint });
    for (const mode of ["allow", "ask", "read_only"] as const) {
      expect(view(mode)).toEqual({ status: "Auto guidance off", detail: undefined, hint });
    }
    expect(view(undefined).status).toBe("Check mode");
  }
});

test("a shared source appears once and mixed sources stay identifiable", () => {
  const space: PermissionRuleItem = {
    ...send,
    id: "local",
    list: { kind: "space", space_id: "home" }
  };
  const spaceNames = { home: "Home" };
  const row = (
    rule: PermissionRuleItem,
    inherited: PermissionRuleItem[],
    mode: "safe" | "read_only" = "safe"
  ) =>
    scopedRuleSummary({
      rule,
      scope: { ...scope, inherited },
      mode,
      spaceNames,
      sharedOrigin: inheritedRuleGroup(inherited, spaceNames).sharedOrigin
    });
  expect(inheritedRuleGroup([send]).label).toBe("1 global rule");
  expect(row(send, [send])).toEqual({ status: "Asks first", detail: undefined });
  expect(row(send, [send], "read_only")).toEqual({
    status: "Blocked",
    detail: "Saved as Ask. Read only mode"
  });
  expect(inheritedRuleGroup([space], spaceNames).label).toBe("1 rule from Home");
  expect(row(space, [space])).toEqual({ status: "Asks first", detail: undefined });
  expect(inheritedRuleGroup([space, send], spaceNames).label).toBe("2 inherited rules");
  expect(row(space, [space, send]).detail).toContain("Home");
  expect(row(send, [space, send]).detail).toBe("Global");
  expect(row(send, [space, send], "read_only").detail).toContain("Ask");
  const other: PermissionRuleItem = {
    ...space,
    id: "other",
    list: { kind: "space", space_id: "other" }
  };
  expect(inheritedRuleGroup([space, other]).sharedOrigin).toBe(false);
});
