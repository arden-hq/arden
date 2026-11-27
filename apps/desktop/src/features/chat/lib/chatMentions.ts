import { nameText } from "@arden-hq/protocol/sessions";
import { sessionByRef } from "@/stores/session-sets";
import { skillMentions, type Skill } from "@arden-hq/protocol/skills";
import type { SessionListItem } from "@/api/types";
import { isMentionableChat } from "@/domain/chat/sessionPresentation";

function splitSkillMentions(content: string, skills: Skill[]): Array<string | Skill> | null {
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

const CHAT_REF_RE = /(?:^|(?<=\s))@([a-z0-9]+(?:-[a-z0-9]+)*~[a-z0-9]{6})(?![a-z0-9~-])/g;
const CHAT_REF_CANDIDATE_RE = /@([a-z0-9]+(?:-[a-z0-9]+)*~[a-z0-9]{6})/g;

export type MentionSegment =
  | string
  | { kind: "skill"; skill: Skill }
  | { kind: "chat"; session: SessionListItem };

function splitChatMentions(
  content: string,
  sessions: SessionListItem[]
): Array<string | SessionListItem> | null {
  const segments: Array<string | SessionListItem> = [];
  let cursor = 0;
  let found = false;
  for (const match of content.matchAll(CHAT_REF_RE)) {
    const session = sessionByRef(sessions, match[1]);
    if (!session) continue;
    found = true;
    if (match.index > cursor) segments.push(content.slice(cursor, match.index));
    segments.push(session);
    cursor = match.index + match[0].length;
  }
  if (!found) return null;
  if (cursor < content.length) segments.push(content.slice(cursor));
  return segments;
}

export function chatRefsIn(content: string): ReadonlySet<string> {
  const refs = new Set<string>();
  for (const match of content.matchAll(CHAT_REF_CANDIDATE_RE)) if (match[1]) refs.add(match[1]);
  return refs;
}

export function splitMentions(
  content: string,
  skills: Skill[],
  sessions: SessionListItem[]
): MentionSegment[] | null {
  const skillSegments = splitSkillMentions(content, skills) ?? [content];
  const out: MentionSegment[] = [];
  let found = false;
  for (const segment of skillSegments) {
    if (typeof segment !== "string") {
      out.push({ kind: "skill", skill: segment });
      found = true;
      continue;
    }
    const chatSegments = splitChatMentions(segment, sessions);
    if (!chatSegments) {
      out.push(segment);
      continue;
    }
    found = true;
    for (const piece of chatSegments) {
      if (typeof piece === "string") out.push(piece);
      else out.push({ kind: "chat", session: piece });
    }
  }
  return found ? out : null;
}

export function filterChatTargets(
  sessions: SessionListItem[],
  query: string,
  excludeSessionId: string | null
): SessionListItem[] {
  const q = query.toLowerCase();
  return sessions
    .filter(
      (s) =>
        isMentionableChat(s) &&
        s.session_id !== excludeSessionId &&
        (!q || (nameText(s.name) ?? "").toLowerCase().includes(q))
    )
    .slice(0, 8);
}
