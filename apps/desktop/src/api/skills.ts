import {
  type MarketplaceSkill,
  type Skill,
  type SkillContent,
  type SkillRecipe,
  type SkillRecipeDraft,
  skillDecoders,
  skillRequests,
  skillRoutes
} from "@arden-hq/protocol/skills";
import { apiDecoded } from "@/api/core";

export async function listSkills(): Promise<Skill[]> {
  const { skills } = await apiDecoded(skillRoutes.collection, skillDecoders.list);
  return [...skills];
}

export async function searchMarketplaceSkills(query: string): Promise<MarketplaceSkill[]> {
  const { skills } = await apiDecoded(
    skillRoutes.marketplaceSearch(query),
    skillDecoders.marketplace
  );
  return [...skills];
}

export async function installMarketplaceSkill(id: string): Promise<void> {
  await apiDecoded(skillRoutes.marketplaceInstall, skillDecoders.installed, {
    method: "POST",
    body: skillRequests.installMarketplace(id)
  });
}

export async function fetchSkillContent(name: string): Promise<SkillContent> {
  return apiDecoded(skillRoutes.content(name), skillDecoders.content);
}

export async function setSkillEnabled(name: string, enabled: boolean): Promise<void> {
  await apiDecoded(skillRoutes.item(name), skillDecoders.toggled, {
    method: "PATCH",
    body: skillRequests.setEnabled(enabled)
  });
}

export async function removeSkill(name: string): Promise<void> {
  await apiDecoded(skillRoutes.item(name), skillDecoders.removed, { method: "DELETE" });
}

export async function createRecipe(recipe: SkillRecipe): Promise<Skill> {
  return apiDecoded(skillRoutes.recipes, skillDecoders.skill, {
    method: "POST",
    body: skillRequests.recipe(recipe)
  });
}

export async function updateRecipe(name: string, recipe: SkillRecipe): Promise<Skill> {
  return apiDecoded(skillRoutes.recipe(name), skillDecoders.skill, {
    method: "PUT",
    body: skillRequests.recipe(recipe)
  });
}

export async function draftRecipe(text: string): Promise<SkillRecipeDraft> {
  return apiDecoded(skillRoutes.recipeDraft, skillDecoders.recipeDraft, {
    method: "POST",
    body: skillRequests.recipeDraft({ text })
  });
}
