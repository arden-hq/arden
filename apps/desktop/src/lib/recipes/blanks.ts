import type { Skill, SkillRecipe } from "@arden-hq/protocol/skills";

export type RecipeSkill = Skill & { readonly recipe: SkillRecipe };

export interface Blank {
  readonly start: number;
  readonly end: number;
}

const NAME = String.raw`\p{L}(?:[\p{L}\p{N} '’/-]{0,58}[\p{L}\p{N}])?`;
const BLANK = new RegExp(String.raw`(?<!\{)\{(${NAME})\}(?!\})`, "gu");
const WHOLE_NAME = new RegExp(`^${NAME}$`, "u");
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

export function blankName(words: string): string | undefined {
  const name = words.trim().replace(/\s+/g, " ").toLowerCase();
  return WHOLE_NAME.test(name) ? name : undefined;
}

export function recipeBlanks(text: string): Blank[] {
  const code = Array.from(text.matchAll(CODE), (match) => ({
    start: match.index,
    end: match.index + match[0].length
  }));
  return Array.from(text.matchAll(BLANK), (match) => ({
    start: match.index,
    end: match.index + match[0].length
  })).filter((blank) => !code.some((span) => blank.start < span.end && span.start < blank.end));
}
