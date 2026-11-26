import { useCallback, useSyncExternalStore } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { readToolCatalog, subscribeToolCatalog, toolCatalogTitles } from "@/domain/tool-display";
import { toolTitle } from "@/domain/activity/toolTitle";

function useToolTitles(): (toolName: string) => string {
  const titles = useSyncExternalStore(subscribeToolCatalog, toolCatalogTitles, toolCatalogTitles);
  useAsyncWork(() => (titles === undefined ? readToolCatalog() : undefined), [titles]);
  return useCallback((toolName) => toolTitle(toolName, titles?.get(toolName)), [titles]);
}

export function useToolTitle(toolName: string): string {
  return useToolTitles()(toolName);
}
