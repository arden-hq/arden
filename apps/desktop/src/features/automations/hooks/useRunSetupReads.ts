import type { AutomationChatChoice } from "@arden-hq/protocol/automations";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import type { SessionListItem } from "@/api/types";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { modelTail } from "@/lib/models/modelNames";
import { chatName } from "@/domain/chat/sessionPresentation";
import { effectiveBackgroundLimit, TOKEN_CAP } from "@arden-hq/protocol/settings";
import { stopPercent } from "@/lib/planLimits";
import { usePlanLimitsStore } from "@/stores/plan-limits";
import { AUTOMATION_CHAT_CHOICE_KIND } from "@/lib/protocolValues/automations";

const BACKGROUND_MODEL_LABEL = "Background model";

export function useAutomationModel({
  model,
  chatModel
}: {
  model: string | null;
  chatModel?: string | null | undefined;
}): { effectiveModel: string; label: string } {
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const inheritedChatModel =
    chatModel === undefined ? undefined : (chatModel ?? config?.models.chat.modelId);
  const effectiveModel =
    model ?? inheritedChatModel ?? config?.models.roles.background?.modelId ?? "";
  if (model) return { effectiveModel, label: modelTail(model) };
  return {
    effectiveModel,
    label: chatModel === undefined ? BACKGROUND_MODEL_LABEL : pickModelName(effectiveModel, catalog)
  };
}

export interface PlanLimits {
  readonly background: number | null;
  readonly pauseAt: number | null;
  readonly cap: number | null;
}

export function useAutomationPlanLimits(automationId: string): PlanLimits | null {
  const settings = usePlanLimitsStore((state) => state.settings);
  if (settings === null) return null;
  const own = settings.automationLimits[automationId];
  return {
    background: stopPercent(effectiveBackgroundLimit(settings)),
    pauseAt: own === undefined ? null : stopPercent(own.pause),
    cap: own?.cap.kind === TOKEN_CAP.capped ? own.cap.tokens : null
  };
}

export function chatRowLabel(choice: AutomationChatChoice, chosen: SessionListItem | null): string {
  if (choice.kind === AUTOMATION_CHAT_CHOICE_KIND.own) return "Its own chat";
  return chosen === null ? "One of your chats" : chatName(chosen);
}
