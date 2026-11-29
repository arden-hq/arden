import { fetchAutomations } from "@/actions/automations";
import { markConversationRead } from "@/actions/read-state";
import { refreshSessions } from "@/actions/session-roster";
import { type ServerEventEffect } from "@/stores/chat-stream";
import { answerDesktopTool } from "@/actions/desktopTools";
import { refreshArdenTerminals, useArdenTerminalsStore } from "@/stores/arden-terminals";

export function runServerEffects(effects: readonly ServerEventEffect[]): void {
  for (const effect of effects) {
    switch (effect.type) {
      case "mark_read":
        void markConversationRead(effect.sessionId).catch(() => undefined);
        break;
      case "refresh_automations":
        void fetchAutomations();
        break;
      case "refresh_sessions":
        void refreshSessions();
        break;
      case "refresh_terminals":
        if (useArdenTerminalsStore.getState().sessionId === effect.sessionId)
          void refreshArdenTerminals(effect.sessionId);
        break;
      case "desktop_tool":
        answerDesktopTool(effect);
        break;
    }
  }
}
