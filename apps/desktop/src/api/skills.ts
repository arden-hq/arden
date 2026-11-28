import {
  type MarketplaceSkill,
  type Skill,
  type SkillContent,
  skillRequests,
  skillRoutes
} from "@arden-hq/protocol/skills";
import { apiJson } from "@/api/core";

export async function listSkills(): Promise<Skill[]> {
  const { skills } = await apiJson<{ readonly skills: readonly Skill[] }>(skillRoutes.collection);
  return [...skills];
}

export async function searchMarketplaceSkills(query: string): Promise<MarketplaceSkill[]> {
  const { skills } = await apiJson<{ readonly skills: readonly MarketplaceSkill[] }>(
    skillRoutes.marketplaceSearch(query)
  );
  return [...skills];
}

export async function installMarketplaceSkill(id: string): Promise<void> {
  await apiJson(skillRoutes.marketplaceInstall, {
    method: "POST",
    body: skillRequests.installMarketplace(id)
  });
}

export async function fetchSkillContent(name: string): Promise<SkillContent> {
  return apiJson<SkillContent>(skillRoutes.content(name));
}

export async function setSkillEnabled(name: string, enabled: boolean): Promise<void> {
  await apiJson(skillRoutes.item(name), {
    method: "PATCH",
    body: skillRequests.setEnabled(enabled)
  });
}

export async function removeSkill(name: string): Promise<void> {
  await apiJson(skillRoutes.item(name), { method: "DELETE" });
}
