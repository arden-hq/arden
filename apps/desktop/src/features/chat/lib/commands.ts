import type { EntityReference } from "@/lib/navigation/entityReferences";
import { useMemo } from "react";

import { BUILTIN_COMMANDS } from "@/actions/builtins";
import { useStore } from "@/stores";
import type { SessionListItem } from "@/api/types";
import { formatRelativePast } from "@/lib/format/format";
import { filterChatTargets } from "@/features/chat/lib/chatMentions";
import { recipeMatches, recipesFor, selectComposerSpaceId } from "@/features/chat/lib/recipes";
import type { RecipeSkill } from "@/lib/recipes/blanks";

export interface CommandEntry {
  name: string;
  description: string;
  kind: "builtin" | "skill" | "recipe" | "chat" | "reference";
  reference?: EntityReference | undefined;
  recipe?: RecipeSkill | undefined;
  session?: SessionListItem | undefined;
}

export function useChatTargetList(query: string): CommandEntry[] {
  const sessions = useStore((s) => s.sessions);
  const currentSessionId = useStore((s) => s.currentSessionId);
  return useMemo(
    () =>
      filterChatTargets(sessions, query, currentSessionId).map((session) => ({
        name: (session.name ?? "").trim() || "untitled chat",
        description: formatRelativePast(session.last_activity),
        kind: "chat" as const,
        session
      })),
    [sessions, query, currentSessionId]
  );
}

export function useCommandList(): CommandEntry[] {
  const skills = useStore((s) => s.skills);
  const spaceId = useStore(selectComposerSpaceId);
  return useMemo(() => {
    const recipes: CommandEntry[] = recipesFor(skills, spaceId).map((recipe) => ({
      name: recipe.name,
      description: recipe.description,
      kind: "recipe" as const,
      recipe
    }));
    const builtins: CommandEntry[] = BUILTIN_COMMANDS.filter((c) => !c.hidden).map((c) => ({
      name: c.name,
      description: c.description,
      kind: "builtin" as const
    }));
    const skillEntries: CommandEntry[] = skills
      .filter(
        (skill) =>
          skill.enabled && skill.recipe === null && (!skill.builtin || skill.invocable === true)
      )
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        kind: "skill" as const
      }));
    return [...recipes, ...builtins, ...skillEntries];
  }, [skills, spaceId]);
}

export function filterCommands(all: CommandEntry[], query: string): CommandEntry[] {
  const q = query.toLowerCase();
  if (!q) return all;
  return all.filter((c) =>
    c.recipe ? recipeMatches(c.recipe, q) : c.name.toLowerCase().startsWith(q)
  );
}

export function mentionEntries(
  references: CommandEntry[],
  skills: CommandEntry[],
  chats: CommandEntry[]
): CommandEntry[] {
  const entities = references.filter((entry) => entry.reference?.kind !== "place");
  const places = references.filter((entry) => entry.reference?.kind === "place");
  return [...entities, ...skills, ...places, ...chats];
}
