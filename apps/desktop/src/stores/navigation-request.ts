import { create } from "zustand";
import type {
  TranscriptDestinationRef,
  TranscriptNavigationRequest
} from "@arden-hq/protocol/chat";
import {
  APP_DESTINATION_REF_KIND,
  LEGACY_APP_DESTINATION_WORK,
  resolveSettingsTab,
  resolveSettingsTarget
} from "@/lib/navigation/appDestination";
import { isRecord } from "@arden-hq/std/json";

export type NavigationRequest = TranscriptNavigationRequest;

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

const nullableRef = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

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

function destinationRefFromData(value: unknown): TranscriptDestinationRef | undefined {
  if (!isRecord(value)) return undefined;
  switch (value["kind"]) {
    case APP_DESTINATION_REF_KIND.home:
      return { kind: "home" };
    case APP_DESTINATION_REF_KIND.session: {
      const ref = nullableRef(value["session_ref"]);
      return ref ? { kind: "session", session_ref: ref, turn_id: null } : undefined;
    }
    case APP_DESTINATION_REF_KIND.space: {
      const spaceId = nullableRef(value["space_id"]);
      return spaceId ? { kind: "space", space_id: spaceId } : undefined;
    }
    case APP_DESTINATION_REF_KIND.settings: {
      const target =
        typeof value["target"] === "string" ? resolveSettingsTarget(value["target"]) : null;
      if (target !== null) {
        return { kind: "settings", tab: target.tab, target: target.id };
      }
      const tab = value["tab"];
      return {
        kind: "settings",
        tab: typeof tab === "string" ? resolveSettingsTab(tab) : null
      };
    }
    case APP_DESTINATION_REF_KIND.automation:
      return { kind: "automation", automation_ref: nullableRef(value["automation_ref"]) };
    case APP_DESTINATION_REF_KIND.task: {
      const itemId = nullableRef(value["item_id"]);
      return itemId ? { kind: "task", item_id: itemId } : undefined;
    }
    case LEGACY_APP_DESTINATION_WORK: {
      const itemId = nullableRef(value["item_id"]);
      return itemId ? { kind: "task", item_id: itemId } : { kind: "home" };
    }
    case APP_DESTINATION_REF_KIND.memory:
      return { kind: "memory", path: nullableRef(value["path"]) };
    default:
      return undefined;
  }
}
