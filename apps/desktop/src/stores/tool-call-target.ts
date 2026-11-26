import {
  mayCloseJsonContainer,
  projectToolCallArguments
} from "@/domain/activity/toolCallMetadata";
import { parseCallArgs } from "@arden-hq/protocol/views";

function toolLabel(name: string, displayName?: string): string {
  return displayName || name;
}

function renderArgValue(value: unknown): string {
  const rendered = JSON.stringify(value);
  return rendered === undefined ? String(value) : rendered;
}

export function formatCallTarget(name: string, argsJson: string, displayName?: string): string {
  const label = toolLabel(name, displayName);
  if (!mayCloseJsonContainer(argsJson)) return label;
  const args = parseCallArgs(projectToolCallArguments(argsJson).args);
  if (!args) return label;
  const entries = Object.entries(args);
  if (entries.length === 0) return label;
  const parts = entries.map(([key, value]) => {
    return `${key}=${renderArgValue(value)}`;
  });
  return `${label}(${parts.join(", ")})`;
}
