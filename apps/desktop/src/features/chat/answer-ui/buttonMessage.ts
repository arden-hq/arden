import { ACTION_STEPS } from "@openuidev/react-lang";

export function buttonMessage(label: string, action: unknown): string | undefined {
  const message = action === undefined || action === null ? label : firstMessage(action);
  if (message === undefined) return undefined;
  const text = message.replace(/[,\s]+$/, "") + (message.trim().endsWith(",") ? "." : "");
  return text.trim() === "" ? undefined : text;
}

function firstMessage(action: unknown): string | undefined {
  if (typeof action !== "object" || action === null || !("steps" in action)) return undefined;
  const { steps } = action;
  if (!Array.isArray(steps)) return undefined;
  for (const step of steps) {
    if (
      typeof step === "object" &&
      step !== null &&
      "type" in step &&
      step.type === ACTION_STEPS.ToAssistant &&
      "message" in step &&
      typeof step.message === "string"
    )
      return step.message;
  }
  return undefined;
}
