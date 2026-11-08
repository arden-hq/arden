import { create } from "zustand";
import { isAppSettingsTab, type AppDestinationRef } from "@/lib/navigation/appDestination";
import { isRecord } from "@arden-hq/std/json";

export interface NavigationRequest {
  readonly destination: AppDestinationRef;
  readonly label: string;
}

export const useOpenedNavigationStore = create<{ readonly toolCallIds: ReadonlySet<string> }>(
  () => ({
    toolCallIds: new Set()
  })
);

export function markNavigationOpened(toolCallId: string): void {
  useOpenedNavigationStore.setState((state) => ({
    toolCallIds: new Set(state.toolCallIds).add(toolCallId)
  }));
}

const optionalRef = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export function navigationRequestFromToolResultData(data: unknown): NavigationRequest | undefined {
  if (!isRecord(data)) return undefined;
  const navigation = data["navigation"];
  if (!isRecord(navigation)) return undefined;
  const label = navigation["label"];
  if (typeof label !== "string" || label.length === 0) return undefined;
  const destination = destinationRefFromData(navigation["destination"]);
  if (!destination) return undefined;
  return { destination, label };
}

function destinationRefFromData(value: unknown): AppDestinationRef | undefined {
  if (!isRecord(value)) return undefined;
  switch (value["kind"]) {
    case "home":
      return { kind: "home" };
    case "session": {
      const ref = optionalRef(value["session_ref"]);
      return ref ? { kind: "session", session_ref: ref } : undefined;
    }
    case "space": {
      const spaceId = optionalRef(value["space_id"]);
      return spaceId ? { kind: "space", space_id: spaceId } : undefined;
    }
    case "settings": {
      const tab = value["tab"];
      return {
        kind: "settings",
        tab: typeof tab === "string" && isAppSettingsTab(tab) ? tab : undefined
      };
    }
    case "automation":
      return { kind: "automation", automation_ref: optionalRef(value["automation_ref"]) };
    case "task": {
      const itemId = optionalRef(value["item_id"]);
      return itemId ? { kind: "task", item_id: itemId } : undefined;
    }
    case "work": {
      const itemId = optionalRef(value["item_id"]);
      return itemId ? { kind: "task", item_id: itemId } : { kind: "home" };
    }
    case "memory":
      return { kind: "memory", path: optionalRef(value["path"]) };
    default:
      return undefined;
  }
}
