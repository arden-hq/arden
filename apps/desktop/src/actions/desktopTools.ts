import { isTourRequest, startTour } from "@/actions/tour";
import { getState } from "@/stores";
import type { ServerEventEffect } from "@/stores/chat-stream";
import { isRecord } from "@arden-hq/std/json";

type DesktopToolEffect = Extract<ServerEventEffect, { type: "desktop_tool" }>;

const answered = new Set<string>();

export function answerDesktopTool(effect: DesktopToolEffect): void {
  if (answered.has(effect.toolCallId)) return;
  answered.add(effect.toolCallId);
  const args = parseArguments(effect.arguments);
  switch (effect.app) {
    case "tour":
      if (effect.sessionId !== null && effect.sessionId !== getState().currentSessionId) return;
      startTour(isTourRequest(args.group) ? args.group : "all");
      return;
  }
}

function parseArguments(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}
