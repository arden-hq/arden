import { selectSettledSession } from "@/stores/session-sets";
import type { Skill } from "@arden-hq/protocol/skills";

import type { RecipeSkill } from "@/lib/recipes/blanks";

import type { State } from "@/stores/types";

const isRecipe = (skill: Skill): skill is RecipeSkill => skill.recipe !== null;

export function selectComposerSpaceId(state: State): string | null {
  if (state.currentSessionId === null) return state.pendingNewChatSpaceId ?? null;
  return selectSettledSession(state)?.space_id ?? null;
}

export function recipesFor(skills: readonly Skill[], spaceId: string | null): RecipeSkill[] {
  const recipes = skills.filter((skill): skill is RecipeSkill => skill.enabled && isRecipe(skill));
  const saved = recipes.filter((skill) => !skill.builtin);
  const here = saved.filter((skill) => spaceId !== null && skill.recipe.space_id === spaceId);
  const everywhere = saved.filter((skill) => skill.recipe.space_id === null);
  const own = [...here, ...everywhere];
  return own.length > 0 ? own : recipes.filter((skill) => skill.builtin);
}

export function recipeMatches(skill: RecipeSkill, query: string): boolean {
  const q = query.toLowerCase();
  if (!q) return true;
  if (skill.name.startsWith(q)) return true;
  return skill.recipe.title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((word) => word.startsWith(q));
}
