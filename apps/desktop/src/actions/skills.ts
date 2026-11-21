import { UI_ROLE } from "@/stores/types";
import { fetchSkillContent, listSkills } from "@/api/skills";
import { getState } from "@/stores";
import { viewState } from "@/stores/view";
import { userErrorText } from "@/lib/format/userErrorText";

export async function fetchSkills(): Promise<void> {
  const s = getState();
  try {
    const skills = await listSkills();
    s.setSkills(skills);
  } catch {}
}

export async function viewSkill(name: string): Promise<void> {
  const s = getState();
  try {
    const data = await fetchSkillContent(name);
    viewState().setViewingMarkdown({
      title: data.name,
      subtitle: data.description,
      content: data.content
    });
  } catch (error) {
    s.appendLocalMessage({
      id: crypto.randomUUID(),
      role: UI_ROLE.error,
      content: userErrorText(error)
    });
  }
}
