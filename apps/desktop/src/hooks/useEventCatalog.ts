import { useEffect, useSyncExternalStore } from "react";
import type { AutomationEventCatalogEntry } from "@arden-hq/protocol/automations";
import { eventCatalog, refreshEventCatalog, subscribeEventCatalog } from "@/api/eventCatalog";
import { refreshWhenStale } from "@/lib/dom/focusRefresh";

export const useEventCatalog = (): AutomationEventCatalogEntry[] => {
  const catalog = useSyncExternalStore(subscribeEventCatalog, eventCatalog, eventCatalog);
  useEffect(() => {
    void refreshEventCatalog();
    const refresh = refreshWhenStale(() => {
      void refreshEventCatalog();
    });
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return catalog;
};

export { fieldsForEvent } from "@/api/eventCatalog";
