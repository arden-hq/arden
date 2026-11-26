import { useSyncExternalStore } from "react";
import type { AutomationEventCatalogEntry } from "@arden-hq/protocol/automations";
import { eventCatalog, refreshEventCatalog, subscribeEventCatalog } from "@/api/eventCatalog";
import { refreshWhenStale } from "@/lib/dom/focusRefresh";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOnMount } from "@/lib/react/useOnMount";

const refreshOnFocus = refreshWhenStale(() => {
  void refreshEventCatalog();
});

export const useEventCatalog = (): AutomationEventCatalogEntry[] => {
  const catalog = useSyncExternalStore(subscribeEventCatalog, eventCatalog, eventCatalog);
  useOnMount(() => {
    void refreshEventCatalog();
  });
  useEventListener(window, "focus", refreshOnFocus);
  return catalog;
};

export { fieldsForEvent } from "@/api/eventCatalog";
