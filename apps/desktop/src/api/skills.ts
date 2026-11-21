import {
  type MarketplaceSkill,
  type Skill,
  type SkillContent,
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
