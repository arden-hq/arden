import { UI_ROLE } from "@/stores/types";
import { quoted } from "@arden-hq/std/count";
import type { SkillRecipe } from "@arden-hq/protocol/skills";
import {
  createRecipe,
  fetchSkillContent,
  listSkills,
  removeSkill,
  setSkillEnabled,
  updateRecipe
} from "@/api/skills";
import { showNotice } from "@/lib/toast/toast";
import { getState } from "@/stores";
import { viewState } from "@/stores/view";
import { userErrorText } from "@/lib/format/userErrorText";
import { reportActionFailure } from "@/lib/format/actionFailure";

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

export async function saveRecipe(recipe: SkillRecipe): Promise<boolean> {
  const standIn = `saving-${crypto.randomUUID()}`;
  const s = getState();
  s.setSkills([
    {
      name: standIn,
      description: recipe.prompt,
      version: null,
      enabled: true,
      builtin: false,
      recipe
    },
    ...getState().skills
  ]);
  try {
    await createRecipe(recipe);
    await fetchSkills();
    return true;
  } catch (error) {
    s.setSkills(getState().skills.filter((skill) => skill.name !== standIn));
    showNotice({
      title: `Couldn’t save the Recipe ${quoted(recipe.title)}`,
      detail: reportActionFailure("create Recipe", error, { context: { title: recipe.title } }),
      status: { word: "failed", tone: "danger" }
    });
    return false;
  }
}

export async function editRecipe(name: string, recipe: SkillRecipe): Promise<boolean> {
  const before = getState().skills;
  getState().setSkills(
    before.map((skill) =>
      skill.name === name ? { ...skill, description: recipe.prompt, recipe } : skill
    )
  );
  try {
    await updateRecipe(name, recipe);
    await fetchSkills();
    return true;
  } catch (error) {
    getState().setSkills(before);
    showNotice({
      title: `Couldn’t save the Recipe ${quoted(recipe.title)}`,
      detail: reportActionFailure("edit Recipe", error, { context: { name } }),
      status: { word: "failed", tone: "danger" }
    });
    return false;
  }
}

export async function setRecipeEnabled(name: string, enabled: boolean): Promise<void> {
  const before = getState().skills;
  getState().setSkills(
    before.map((skill) => (skill.name === name ? { ...skill, enabled } : skill))
  );
  try {
    await setSkillEnabled(name, enabled);
    await fetchSkills();
  } catch (error) {
    getState().setSkills(before);
    showNotice({
      title: "Couldn’t change the Recipe",
      detail: reportActionFailure("turn Recipe on or off", error, { context: { name, enabled } }),
      status: { word: "failed", tone: "danger" }
    });
  }
}

export async function deleteRecipe(name: string, title: string): Promise<void> {
  const before = getState().skills;
  getState().setSkills(before.filter((skill) => skill.name !== name));
  try {
    await removeSkill(name);
    await fetchSkills();
  } catch (error) {
    getState().setSkills(before);
    showNotice({
      title: `Couldn’t delete the Recipe ${quoted(title)}`,
      detail: reportActionFailure("delete Recipe", error, { context: { name } }),
      status: { word: "failed", tone: "danger" }
    });
  }
}
