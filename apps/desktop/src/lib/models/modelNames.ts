import type { ModelOption, ModelProvider, ServiceTier } from "@arden-hq/protocol/models";

export function modelTail(model: string): string {
  const slash = model.lastIndexOf("/");
  return slash >= 0 ? model.slice(slash + 1) : model;
}

export function providerName(provider: Pick<ModelProvider, "id" | "name">): string {
  return provider.name.trim() || provider.id;
}

export function modelName(model: Pick<ModelOption, "id" | "name">): string {
  return model.name.trim() || modelTail(model.id);
}

const MODEL_NAME_STEMS = ["gpt", "claude", "gemini", "llama", "mistral", "qwen", "grok"];

export function prettyModelName(model: string): string {
  const parts = modelTail(model).split("-").filter(Boolean);
  const [stem] = parts;
  if (parts.length > 1 && stem !== undefined && MODEL_NAME_STEMS.includes(stem.toLowerCase()))
    parts.shift();
  const words: string[] = [];
  for (const part of parts) {
    const numeric = /^\d/.test(part);
    const previous = words.at(-1);
    if (numeric && previous !== undefined && /^\d/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
      continue;
    }
    words.push(numeric ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`);
  }
  return words.join(" ") || modelTail(model);
}

const REASONING_EFFORT_LABELS: Record<string, string> = {
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra"
};

export function reasoningEffortLabel(effort: string | null): string {
  if (effort === null) return "Model default";
  return REASONING_EFFORT_LABELS[effort] ?? `${effort.slice(0, 1).toUpperCase()}${effort.slice(1)}`;
}

const SERVICE_TIER_LABELS: Record<ServiceTier, string> = {
  standard: "Standard",
  fast: "Fast",
  ultrafast: "Ultrafast"
};

export function serviceTierLabel(tier: ServiceTier | null): string {
  return tier === null ? SERVICE_TIER_LABELS.standard : SERVICE_TIER_LABELS[tier];
}
