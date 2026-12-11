import { SKILL_PLACE } from "@arden-hq/protocol/skills";
import { nameText } from "@arden-hq/protocol/sessions";
import { type EntityReference } from "@/lib/navigation/entityReferences";
import { useMemo } from "react";

import { BUILTIN_COMMANDS } from "@/actions/builtins";
import { useStore } from "@/stores";
import type { SessionListItem } from "@/api/types";
import { formatRelativePast } from "@/lib/format/format";
import { filterChatTargets } from "@/features/chat/lib/chatMentions";

export interface CommandEntry {
  name: string;
  description: string;
  kind: "builtin" | "skill" | "chat" | "reference";
  reference?: EntityReference | undefined;
  session?: SessionListItem | undefined;
}

const EMPTY_COMMANDS: CommandEntry[] = [];

export function useChatTargetList(query: string, enabled = true): CommandEntry[] {
  const sessions = useStore((s) => (enabled ? s.sessions : undefined));
  const currentSessionId = useStore((s) => (enabled ? s.currentSessionId : null));
  return useMemo(() => {
    if (!enabled || sessions === undefined) return EMPTY_COMMANDS;
    return filterChatTargets(sessions, query, currentSessionId).map((session) => ({
      name: (nameText(session.name) ?? "").trim() || "untitled chat",
      description: formatRelativePast(session.last_activity),
      kind: "chat" as const,
      session
    }));
  }, [enabled, sessions, query, currentSessionId]);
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
  const entities = references.filter((entry) => entry.reference?.kind !== "place");
  const places = references.filter((entry) => entry.reference?.kind === "place");
  return [...entities, ...skills, ...places, ...chats];
}
