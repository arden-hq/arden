import { SKILL_PLACE } from "@arden-hq/protocol/skills";
import { nameText } from "@arden-hq/protocol/sessions";
import { type EntityReference, ENTITY_REFERENCE_KIND } from "@/lib/navigation/entityReferences";
import { useMemo } from "react";

import { BUILTIN_COMMANDS } from "@/actions/builtins";
import { useStore } from "@/stores";
import type { SessionListItem } from "@/api/types";
import { formatRelativePast } from "@/lib/format/format";
import { filterChatTargets } from "@/features/chat/lib/chatMentions";

export const COMMAND_ENTRY_KIND = {
  builtin: "builtin",
  skill: "skill",
  chat: "chat",
  reference: "reference"
} as const;

export interface CommandEntry {
  name: string;
  description: string;
  kind: (typeof COMMAND_ENTRY_KIND)[keyof typeof COMMAND_ENTRY_KIND];
  reference?: EntityReference | undefined;
  session?: SessionListItem | undefined;
}

export function useChatTargetList(query: string): CommandEntry[] {
  const sessions = useStore((s) => s.sessions);
  const currentSessionId = useStore((s) => s.currentSessionId);
  return useMemo(
    () =>
      filterChatTargets(sessions, query, currentSessionId).map((session) => ({
        name: (nameText(session.name) ?? "").trim() || "untitled chat",
        description: formatRelativePast(session.last_activity),
        kind: "chat" as const,
        session
      })),
    [sessions, query, currentSessionId]
  );
}

export function useCommandList(): CommandEntry[] {
  const skills = useStore((s) => s.skills);
  return useMemo(() => {
    const builtins: CommandEntry[] = BUILTIN_COMMANDS.filter((c) => !c.hidden).map((c) => ({
      name: c.name,
      description: c.description,
      kind: "builtin" as const
    }));
    const skillEntries: CommandEntry[] = skills
      .filter(
        (skill) =>
          skill.enabled && (skill.place.kind !== SKILL_PLACE.builtin || skill.place.invocable)
      )
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        kind: "skill" as const
      }));
    return [...builtins, ...skillEntries];
  }, [skills]);
}

export function filterCommands(all: CommandEntry[], query: string): CommandEntry[] {
  const q = query.toLowerCase();
  if (!q) return all;
  return all.filter((c) => c.name.toLowerCase().startsWith(q));
}

export function mentionEntries(
  references: CommandEntry[],
  skills: CommandEntry[],
  chats: CommandEntry[]
): CommandEntry[] {
  const entities = references.filter(
    (entry) => entry.reference?.kind !== ENTITY_REFERENCE_KIND.place
  );
  const places = references.filter(
    (entry) => entry.reference?.kind === ENTITY_REFERENCE_KIND.place
  );
  return [...entities, ...skills, ...places, ...chats];
}
