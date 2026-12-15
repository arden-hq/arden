import { useMemo } from "react";
import { AUTOMATION_CHAT_CHOICE } from "@arden-hq/protocol/automations";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { SPACE_CONVERSATION, type SpaceDetail } from "@arden-hq/protocol/spaces";
import type { Automation } from "@/api/types";
import { useStore } from "@/stores";
import { useAutomations } from "@/stores/server-lists";
import { useSessionPage } from "@/stores/session-pages";

export function useSpaceAutomations(detail: SpaceDetail): readonly Automation[] {
  useSessionPage(`space:${detail.key}`, 0);
  const automations = useAutomations();
  const sessions = useStore((state) => state.sessions);
  return useMemo(() => {
    const inSpace = new Set([
      ...(detail.conversation.kind === SPACE_CONVERSATION.opened
        ? [detail.conversation.session_id]
        : []),
      ...sessions.filter((row) => spaceIdOf(row.space) === detail.key).map((row) => row.session_id)
    ]);
    return (automations ?? []).filter(
      (automation) =>
        (automation.chat.kind === AUTOMATION_CHAT_CHOICE.own ||
          automation.chat.kind === AUTOMATION_CHAT_CHOICE.yours) &&
        inSpace.has(automation.chat.session_id)
    );
  }, [automations, sessions, detail]);
}
