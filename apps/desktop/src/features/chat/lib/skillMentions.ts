import { skillMentions, type Skill } from "@arden-hq/protocol/skills";

export function splitSkillMentions(content: string, skills: Skill[]): Array<string | Skill> | null {
  const segments: Array<string | Skill> = [];
  let cursor = 0;
  let found = false;
  for (const match of skillMentions(content)) {
    const skill = skills.find((s) => s.name === match.name);
    if (!skill) continue;
    found = true;
    if (match.start > cursor) segments.push(content.slice(cursor, match.start));
    segments.push(skill);
    cursor = match.end;
  }
  if (!found) return null;
  if (cursor < content.length) segments.push(content.slice(cursor));
  return segments;
}
