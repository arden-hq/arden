import type { ToolCatalogEntry } from "@arden-hq/protocol/tools";

export function formatToolCount(count: number): string {
  return `${count} ${count === 1 ? "tool" : "tools"}`;
}

export function filterArdenOwnedTools(tools: ReadonlyArray<ToolCatalogEntry>): ToolCatalogEntry[] {
  return tools.filter((tool) => !tool.source?.startsWith("mcp:"));
}
