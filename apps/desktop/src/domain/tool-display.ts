import {
  LEGACY_TOOL_DISPLAY,
  type ToolCatalogResponse,
  type ToolDisplay
} from "@arden-hq/protocol/tools";
import { listToolsApi } from "@/api/settings";
import { moduleState } from "@/lib/data/moduleState";

interface ToolCatalogFacts {
  readonly titles: ReadonlyMap<string, string>;
  readonly displays: ReadonlyMap<string, ToolDisplay>;
}

const catalog = moduleState<{
  facts: ToolCatalogFacts | undefined;
  read: Promise<void> | undefined;
  again: boolean;
  readonly listeners: Set<() => void>;
}>(() => ({ facts: undefined, read: undefined, again: false, listeners: new Set() }));

const NO_FACTS: ToolDisplay = {};

export function toolDisplay(name: string): ToolDisplay {
  const facts = catalog().facts;
  if (facts === undefined) return LEGACY_TOOL_DISPLAY[name] ?? NO_FACTS;
  return facts.displays.get(name) ?? NO_FACTS;
}

export function toolCatalogTitles(): ReadonlyMap<string, string> | undefined {
  return catalog().facts?.titles;
}

export function subscribeToolCatalog(listener: () => void): () => void {
  const listeners = catalog().listeners;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readToolCatalog(): Promise<void> {
  const state = catalog();
  if (state.read !== undefined) {
    state.again = true;
    return state.read;
  }
  state.read = listToolsApi()
    .then(holdToolCatalog, () => undefined)
    .finally(() => {
      const now = catalog();
      now.read = undefined;
      if (!now.again) return;
      now.again = false;
      void readToolCatalog();
    });
  return state.read;
}

function holdToolCatalog(response: ToolCatalogResponse): void {
  const state = catalog();
  state.facts = {
    titles: new Map(response.tools.map((tool) => [tool.name, tool.displayName])),
    displays: new Map([
      ...Object.entries(response.unlisted),
      ...response.tools.map((tool) => [tool.name, tool.display] as const)
    ])
  };
  for (const listener of state.listeners) listener();
}
