import { fetchEventCatalogApi } from "@/api/automations";
import type {
  AutomationCondition,
  AutomationConditionOperator,
  AutomationEventCatalogEntry,
  AutomationEventCatalogField
} from "@arden-hq/protocol/automations";
import {
  AUTOMATION_CONDITION_KIND,
  AUTOMATION_CONDITION_OPERATOR
} from "@/lib/protocolValues/automations";

let cached: AutomationEventCatalogEntry[] = [];
let pending: Promise<void> | undefined;
let generation = 0;
const listeners = new Set<() => void>();

export function subscribeEventCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const eventCatalog = (): AutomationEventCatalogEntry[] => cached;

export function refreshEventCatalog(): Promise<void> {
  if (pending) return pending;
  const current = generation;
  pending = fetchEventCatalogApi()
    .then((entries) => {
      if (current === generation) cached = entries;
    })
    .catch(() => {
      if (current === generation) cached = [];
    })
    .finally(() => {
      pending = undefined;
      for (const listener of listeners) listener();
    });
  return pending;
}

export async function invalidateEventCatalog(): Promise<void> {
  generation++;
  cached = [];
  for (const listener of listeners) listener();
  await pending;
  await refreshEventCatalog();
}

export const fieldsForEvent = (
  catalog: AutomationEventCatalogEntry[],
  eventType: string
): AutomationEventCatalogField[] => [
  ...(catalog.find((entry) => entry.event_type === eventType)?.fields ?? [])
];

export const OP_LABELS: Record<AutomationConditionOperator, string> = {
  eq: "is",
  ne: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  exists: "is set"
};

const fieldLabel = (field: string): string => {
  for (const entry of cached ?? []) {
    const match = entry.fields.find((candidate) => candidate.field === field);
    if (match !== undefined) return match.label;
  }
  return field;
};

export const describeCondition = (
  condition: AutomationCondition | null | undefined
): string | null => {
  if (condition === null || condition === undefined) return null;
  switch (condition.kind) {
    case AUTOMATION_CONDITION_KIND.and:
    case AUTOMATION_CONDITION_KIND.or: {
      const parts = condition.conditions
        .map(describeCondition)
        .filter((part): part is string => part !== null);
      if (parts.length === 0) return null;
      return parts.join(condition.kind === AUTOMATION_CONDITION_KIND.and ? " and " : " or ");
    }
    case AUTOMATION_CONDITION_KIND.not: {
      const inner = describeCondition(condition.condition);
      return inner === null ? null : `not ${inner}`;
    }
    case AUTOMATION_CONDITION_KIND.compare: {
      const operator = OP_LABELS[condition.op];
      if (condition.op === AUTOMATION_CONDITION_OPERATOR.exists)
        return `${fieldLabel(condition.field)} ${operator}`;
      const value =
        typeof condition.value === "number"
          ? condition.value.toLocaleString()
          : String(condition.value ?? "");
      return `${fieldLabel(condition.field)} ${operator} ${value}`;
    }
  }
};
