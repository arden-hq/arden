import { useCallback, useEffect, useSyncExternalStore } from "react";
import { readToolCatalog, subscribeToolCatalog, toolCatalogTitles } from "@/domain/tool-display";
import { toolTitle } from "@/domain/activity/toolTitle";

function useToolTitles(): (toolName: string) => string {
  const titles = useSyncExternalStore(subscribeToolCatalog, toolCatalogTitles, toolCatalogTitles);
  useEffect(() => {
    if (titles === undefined) void readToolCatalog();
  }, [titles]);
  return useCallback((toolName) => toolTitle(toolName, titles?.get(toolName)), [titles]);
}

export function useToolTitle(toolName: string): string {
  return useToolTitles()(toolName);
}
