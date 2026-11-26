import { fetchAutomations } from "@/actions/automations";
import { markConversationRead } from "@/actions/read-state";
import { refreshSessions } from "@/actions/session-roster";
import { type ServerEventEffect, SERVER_EVENT_EFFECT_TYPE } from "@/stores/chat-stream";
import { answerDesktopTool } from "@/actions/desktopTools";
import { refreshArdenTerminals, useArdenTerminalsStore } from "@/stores/arden-terminals";

export function runServerEffects(effects: readonly ServerEventEffect[]): void {
  for (const effect of effects) {
    switch (effect.type) {
      case SERVER_EVENT_EFFECT_TYPE.markRead:
        void markConversationRead(effect.sessionId).catch(() => undefined);
        break;
      case SERVER_EVENT_EFFECT_TYPE.refreshAutomations:
        void fetchAutomations();
        break;
      case SERVER_EVENT_EFFECT_TYPE.refreshSessions:
        void refreshSessions();
        break;
      case SERVER_EVENT_EFFECT_TYPE.refreshTerminals:
        if (useArdenTerminalsStore.getState().sessionId === effect.sessionId)
          void refreshArdenTerminals(effect.sessionId);
        break;
      case SERVER_EVENT_EFFECT_TYPE.desktopTool:
        answerDesktopTool(effect);
        break;
    }
  }
}
