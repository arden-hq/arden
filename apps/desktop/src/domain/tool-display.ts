import {
  LEGACY_TOOL_DISPLAY,
  TOOL_DISPLAY_FACTS,
  toolDisplayFact,
  type ToolCatalogResponse,
  type ToolDisplay
} from "@arden-hq/protocol/tools";
import { listToolsApi } from "@/api/settings";
import { moduleState } from "@/lib/data/moduleState";

export type ToolFacts = {
  readonly [Fact in keyof typeof TOOL_DISPLAY_FACTS]?:
    | (typeof TOOL_DISPLAY_FACTS)[Fact][number]
    | undefined;
};

interface ToolCatalogFacts {
  readonly titles: ReadonlyMap<string, string>;
  readonly displays: ReadonlyMap<string, ToolFacts>;
}

const NO_FACTS: ToolFacts = {};

function toolFacts(display: ToolDisplay): ToolFacts {
  return {
    mail: toolDisplayFact(display, "mail"),
    card: toolDisplayFact(display, "card"),
    result: toolDisplayFact(display, "result"),
    refresh: toolDisplayFact(display, "refresh"),
    row: toolDisplayFact(display, "row"),
    trail: toolDisplayFact(display, "trail"),
    app: toolDisplayFact(display, "app")
  };
}

const LEGACY_FACTS: ReadonlyMap<string, ToolFacts> = new Map(
  Object.entries(LEGACY_TOOL_DISPLAY).map(([name, display]) => [name, toolFacts(display)])
);

const catalog = moduleState<{
  facts: ToolCatalogFacts | undefined;
  read: Promise<void> | undefined;
  again: boolean;
  readonly listeners: Set<() => void>;
}>(() => ({ facts: undefined, read: undefined, again: false, listeners: new Set() }));

export function toolDisplay(name: string): ToolFacts {
  const facts = catalog().facts;
  if (facts === undefined) return LEGACY_FACTS.get(name) ?? NO_FACTS;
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
      ...Object.entries(response.unlisted).map(
        ([name, display]) => [name, toolFacts(display)] as const
      ),
      ...response.tools.map((tool) => [tool.name, toolFacts(tool.display)] as const)
    ])
  };
  for (const listener of state.listeners) listener();
}
