import type { ActivityItem } from "@/stores";
import { toolDisplay } from "@/domain/tool-display";

export function loadedSkillNames(items: ReadonlyArray<ActivityItem>): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (toolDisplay(item.kind).row !== "skill") continue;
    const name = skillArgName(item.args) ?? item.target;
    if (name) names.add(name);
  }
  return [...names];
}

function skillArgName(args: string | undefined): string | undefined {
  if (!args) return undefined;
  try {
    const parsed: unknown = JSON.parse(args);
    if (
      parsed &&
      typeof parsed === "object" &&
      "name" in parsed &&
      typeof parsed.name === "string"
    ) {
      return parsed.name;
    }
  } catch {}
  return undefined;
}
