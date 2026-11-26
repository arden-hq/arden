import type { ActivityItem } from "@/stores";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_ROW } from "@/lib/protocolValues/tools";

export function loadedSkillNames(items: ReadonlyArray<ActivityItem>): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (toolDisplay(item.kind).row !== TOOL_DISPLAY_ROW.skill) continue;
    const name = skillArgName(item.args ?? undefined) ?? item.target;
    if (name) names.add(name);
  }
  return [...names];
}

function skillArgName(args: string | undefined): string | undefined {
  if (!args) return undefined;
  const name = parseCallArgs(args)?.name;
  return typeof name === "string" ? name : undefined;
}
