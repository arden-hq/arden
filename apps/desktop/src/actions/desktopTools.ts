import { isTourRequest, startTour } from "@/actions/tour";
import { getState } from "@/stores";
import type { ServerEventEffect } from "@/stores/chat-stream";
import { TOOL_DISPLAY_APP } from "@/lib/protocolValues/tools";
import { parseCallArgs } from "@arden-hq/protocol/views";

type DesktopToolEffect = Extract<ServerEventEffect, { type: "desktop_tool" }>;

const answered = new Set<string>();

export function answerDesktopTool(effect: DesktopToolEffect): void {
  if (answered.has(effect.toolCallId)) return;
  answered.add(effect.toolCallId);
  const args = parseCallArgs(effect.arguments ?? undefined) ?? {};
  switch (effect.app) {
    case TOOL_DISPLAY_APP.tour:
      if (effect.sessionId !== null && effect.sessionId !== getState().currentSessionId) return;
      startTour(isTourRequest(args.group) ? args.group : "all");
      return;
  }
}
