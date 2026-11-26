import { MARKDOWN_VIEW } from "@/stores/peek-types";
import { appendError } from "@/actions/_shared";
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
  try {
    const data = await fetchSkillContent(name);
    viewState().setViewingMarkdown({
      kind: MARKDOWN_VIEW.skill,
      title: data.name,
      subtitle: data.description,
      content: data.content
    });
  } catch (error) {
    appendError(userErrorText(error));
  }
}
